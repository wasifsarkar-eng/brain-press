const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { RuntimeManager } = require('./runtime/runtime-manager');
const { SiteManager, localSiteUrl } = require('./runtime/site-manager');
const { buildAccount, publicAccount } = require('./remote/accounts');
const { SyncManager } = require('./remote/sync-manager');
const { STATE_FILE, legacyUserDataCandidates, migrateLegacyUserData } = require('./legacy-migration');

// Runs before Electron is ready, so the copied Chromium "Local State" (which
// holds the key for saved passwords) is the one Brain Press opens.
const migration = (() => {
  // Test runs and the packaged smoke test pass their own profile folder.
  if (app.commandLine.hasSwitch('user-data-dir')) return { status: 'none' };
  try {
    return migrateLegacyUserData({
      legacyPaths: legacyUserDataCandidates(app.getPath('appData')),
      targetPath: app.getPath('userData')
    });
  } catch (error) {
    return { status: 'failed', error };
  }
})();
const migrationBlocked = migration.status === 'in-use' || migration.status === 'failed';
if (migrationBlocked) {
  dialog.showErrorBox('Brain Press could not move your PressDock data',
    migration.status === 'in-use'
      ? 'PressDock, or a database it started, is still running. Close PressDock (check the system tray and Task Manager), then start Brain Press again. Nothing has been changed.'
      : `Copying ${migration.from || 'the PressDock folder'} failed: ${migration.error.message}\n\nYour PressDock data is untouched. Free some disk space or close programs using it, then start Brain Press again.`);
  app.exit(1);
}

const stateFile = () => path.join(app.getPath('userData'), STATE_FILE);
let state = { workspacePath: '', sites: [], accounts: [] };
let runtimeManager;
let siteManager;
let syncManager;
let mainWindow;
let isQuitting = false;

function saveState() {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  const { sites, ...persisted } = state;
  const temp = `${stateFile()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(persisted, null, 2));
  fs.renameSync(temp, stateFile());
}

function loadState() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch {
    // A missing or unreadable state file starts with a fresh local workspace.
  }
  if (!state.workspacePath) state.workspacePath = path.join(app.getPath('documents'), 'Brain Press');
  if (!Array.isArray(state.accounts)) state.accounts = [];
  fs.mkdirSync(state.workspacePath, { recursive: true });
}

// Connections saved by earlier versions were never usable; their encrypted
// secrets are removed once and replaced by cPanel accounts.
function retireLegacyConnections() {
  if (!Array.isArray(state.connections)) return;
  for (const connection of state.connections) {
    for (const key of [connection?.cpanel?.credentialId, connection?.ssh?.credentialId].filter(Boolean)) {
      try { runtimeManager.credentialStore.delete(key); } catch {}
    }
  }
  delete state.connections;
  saveState();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#f4f6f3',
    title: 'Brain Press',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));
}

function sendProgress(operation, event) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('brainpress:progress', { operation, ...event });
}

function requireSite(siteId) {
  const site = state.sites.find((entry) => entry.id === siteId);
  if (!site || !fs.existsSync(site.folderPath)) throw new Error('That site folder could not be found.');
  return siteManager.readSite(site.folderPath) || site;
}

function requireAccount(accountId) {
  const account = state.accounts.find((entry) => entry.id === String(accountId));
  if (!account) throw new Error('That cPanel account is no longer configured.');
  return account;
}

function refreshSites() {
  state.sites = siteManager.list(state.workspacePath);
  return state.sites;
}

async function publicState() {
  let runtime;
  try {
    await runtimeManager.initialize();
    refreshSites();
    runtime = await runtimeManager.getStatus();
  } catch (error) {
    runtime = { ready: false, error: error.message };
  }
  return {
    workspacePath: state.workspacePath,
    sites: state.sites.map((site) => siteManager.toPublicSite(site)),
    accounts: state.accounts.map(publicAccount),
    migratedFrom: migration.status === 'migrated' ? migration.from : null,
    runtime
  };
}

function linkProjects(account, discovery) {
  return {
    ...discovery,
    projects: discovery.projects.map((project) => {
      const local = state.sites.find((site) => site.remote?.host === account.host
        && site.remote?.username === account.username && site.remote?.path === project.path);
      return { ...project, localSiteId: local?.id || null, localSiteName: local?.name || null };
    })
  };
}

function registerHandlers() {
  ipcMain.handle('app:get-state', publicState);

  ipcMain.handle('workspace:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return publicState();
    state.workspacePath = result.filePaths[0];
    saveState();
    return publicState();
  });

  // --- Local sites
  ipcMain.handle('site:create', async (_event, rawName) => {
    const site = await siteManager.create({ workspacePath: state.workspacePath, name: String(rawName || '') });
    return { ...(await publicState()), selectedSiteId: site.id };
  });

  ipcMain.handle('site:start', async (_event, siteId) => {
    await siteManager.start(requireSite(siteId));
    return publicState();
  });

  ipcMain.handle('site:stop', async (_event, siteId) => {
    await siteManager.stop(requireSite(siteId));
    return publicState();
  });

  ipcMain.handle('site:restart', async (_event, siteId) => {
    await siteManager.restart(requireSite(siteId));
    return publicState();
  });

  ipcMain.handle('site:open-folder', async (_event, siteId) => {
    const error = await shell.openPath(requireSite(siteId).folderPath);
    if (error) throw new Error(error);
  });

  ipcMain.handle('site:open-url', async (_event, siteId) => {
    await shell.openExternal(localSiteUrl(requireSite(siteId)));
  });

  ipcMain.handle('site:open-live-url', async (_event, siteId) => {
    const url = requireSite(siteId).remote?.url;
    if (!url || !/^https?:\/\//.test(url)) throw new Error('This site has no live address.');
    await shell.openExternal(new URL(url).toString());
  });

  ipcMain.handle('site:delete', async (_event, siteId, confirmation) => {
    const site = requireSite(siteId);
    if (String(confirmation || '').trim() !== site.slug) throw new Error(`Type ${site.slug} to confirm deleting this local site.`);
    await siteManager.delete(site, { removeFolder: (folder) => shell.trashItem(folder) });
    return publicState();
  });

  ipcMain.handle('site:db-export', async (_event, siteId) => {
    const site = requireSite(siteId);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export database',
      defaultPath: `${site.slug}-${new Date().toISOString().slice(0, 10)}.sql.gz`,
      filters: [{ name: 'Compressed SQL', extensions: ['gz'] }, { name: 'SQL', extensions: ['sql'] }]
    });
    if (result.canceled || !result.filePath) return null;
    await runtimeManager.database.exportDatabase(site.database.name, result.filePath);
    return result.filePath;
  });

  ipcMain.handle('site:db-import', async (_event, siteId) => {
    const site = requireSite(siteId);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import database',
      properties: ['openFile'],
      filters: [{ name: 'SQL dumps', extensions: ['sql', 'gz'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const backup = syncManager.localBackupPath(site.id, 'local-before-import');
    await runtimeManager.database.exportDatabase(site.database.name, backup);
    await runtimeManager.database.importDatabase(site.database.name, result.filePaths[0]);
    syncManager.pruneLocalBackups(site.id);
    return { imported: result.filePaths[0], backup };
  });

  ipcMain.handle('site:open-backups', async (_event, siteId) => {
    const directory = path.join(runtimeManager.paths.backups, requireSite(siteId).id);
    fs.mkdirSync(directory, { recursive: true });
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
  });

  // --- cPanel accounts
  ipcMain.handle('account:save', async (_event, form) => {
    const input = form || {};
    const next = buildAccount(input, state.accounts);
    const isNew = !state.accounts.some((account) => account.id === next.id);
    const secret = String(input.secret || '');
    if (secret) runtimeManager.credentialStore.set(next.credentialId, secret);
    else if (isNew && next.authType === 'password') throw new Error('Enter the cPanel password for this account.');
    if (!isNew && input.authType !== undefined && next.authType === 'key' && !secret) {
      try { runtimeManager.credentialStore.delete(next.credentialId); } catch {}
    }
    state.accounts = [...state.accounts.filter((account) => account.id !== next.id), next];
    saveState();
    syncManager.forgetAccount(next.id);
    return { ...(await publicState()), savedAccountId: next.id };
  });

  ipcMain.handle('account:delete', async (_event, accountId) => {
    const account = requireAccount(accountId);
    syncManager.forgetAccount(account.id);
    try { runtimeManager.credentialStore.delete(account.credentialId); } catch {}
    state.accounts = state.accounts.filter((entry) => entry.id !== account.id);
    saveState();
    return publicState();
  });

  ipcMain.handle('account:test', async (_event, accountId) => syncManager.testAccount(requireAccount(accountId).id));

  ipcMain.handle('account:trust', async (_event, accountId, fingerprint) => {
    const account = requireAccount(accountId);
    if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(String(fingerprint))) throw new Error('That fingerprint is not valid.');
    account.hostKeyFingerprint = String(fingerprint);
    saveState();
    syncManager.forgetAccount(account.id);
    return syncManager.testAccount(account.id);
  });

  ipcMain.handle('account:discover', async (_event, accountId) => {
    const account = requireAccount(accountId);
    const discovery = await syncManager.discover(account.id);
    refreshSites();
    return linkProjects(account, discovery);
  });

  ipcMain.handle('account:choose-key', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose SSH private key', properties: ['openFile', 'showHiddenFiles'] });
    return result.canceled ? null : result.filePaths[0] || null;
  });

  // --- Pull, push, refresh, restore
  ipcMain.handle('remote:inspect', async (_event, accountId, remotePath) => syncManager.inspect(requireAccount(accountId).id, String(remotePath || '')));

  ipcMain.handle('remote:pull', async (_event, request) => {
    const account = requireAccount(request?.accountId);
    const result = await syncManager.pull({
      accountId: account.id,
      remotePath: String(request?.path || ''),
      name: String(request?.name || '').trim(),
      includeUploads: request?.includeUploads !== false,
      workspacePath: state.workspacePath,
      onProgress: (event) => sendProgress('pull', event)
    });
    return { ...(await publicState()), selectedSiteId: result.site.id, warnings: result.warnings };
  });

  ipcMain.handle('site:refresh', async (_event, siteId, options) => {
    const result = await syncManager.refresh(requireSite(siteId), {
      includeFiles: options?.includeFiles !== false,
      onProgress: (event) => sendProgress('refresh', event)
    });
    return { ...(await publicState()), warnings: result.warnings };
  });

  ipcMain.handle('site:push-preview', async (_event, siteId) => syncManager.pushPreview(requireSite(siteId)));

  ipcMain.handle('site:push', async (_event, siteId, options) => {
    const scopes = options?.scopes || {};
    const result = await syncManager.push(requireSite(siteId), {
      scopes: { database: Boolean(scopes.database), themes: Boolean(scopes.themes), plugins: Boolean(scopes.plugins), uploads: Boolean(scopes.uploads), core: Boolean(scopes.core) },
      confirmation: String(options?.confirmation || ''),
      acknowledgeDrift: options?.acknowledgeDrift === true,
      onProgress: (event) => sendProgress('push', event)
    });
    return { ...(await publicState()), backup: result.backup, warnings: result.warnings };
  });

  ipcMain.handle('site:restore', async (_event, siteId, backupId, confirmation) => {
    await syncManager.restore(requireSite(siteId), String(backupId || ''), {
      confirmation: String(confirmation || ''),
      onProgress: (event) => sendProgress('restore', event)
    });
    return publicState();
  });

  // --- Git add-on
  ipcMain.handle('site:git-enable', async (_event, siteId) => {
    await siteManager.enableGit(requireSite(siteId));
    return publicState();
  });

  ipcMain.handle('site:git-status', async (_event, siteId) => runtimeManager.git.status(requireSite(siteId).folderPath));

  ipcMain.handle('site:git-connect', async (_event, siteId, rawUrl) => {
    await runtimeManager.git.connectRemote(requireSite(siteId).folderPath, rawUrl);
    return publicState();
  });

  ipcMain.handle('site:git-commit', async (_event, siteId, rawMessage) => runtimeManager.git.commit(requireSite(siteId).folderPath, rawMessage));
  ipcMain.handle('site:git-push', async (_event, siteId) => runtimeManager.git.push(requireSite(siteId).folderPath));
  ipcMain.handle('site:git-pull', async (_event, siteId) => runtimeManager.git.pull(requireSite(siteId).folderPath));
}

if (!migrationBlocked) app.whenReady().then(() => {
  loadState();
  runtimeManager = new RuntimeManager({
    userDataPath: app.getPath('userData'),
    resourcesPath: app.isPackaged ? process.resourcesPath : app.getAppPath(),
    isPackaged: app.isPackaged,
    safeStorage
  });
  siteManager = new SiteManager({ runtime: runtimeManager });
  syncManager = new SyncManager({
    runtime: runtimeManager,
    siteManager,
    getAccounts: () => state.accounts,
    logger: { info: (...args) => runtimeManager.logger?.info(...args), warn: (...args) => runtimeManager.logger?.warn(...args) }
  });
  runtimeManager.initialize()
    .then(() => retireLegacyConnections())
    .catch((error) => runtimeManager.logger?.error?.('runtime-initialize-failed', { message: error.message }));
  registerHandlers();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (isQuitting || !runtimeManager) return;
  event.preventDefault();
  isQuitting = true;
  syncManager?.close();
  runtimeManager.stopAll()
    .catch((error) => console.error('Runtime shutdown failed:', error))
    .finally(() => app.quit());
});
