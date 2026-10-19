const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, ipcMain, net, safeStorage, screen, session, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { RuntimeManager } = require('./runtime/runtime-manager');
const { SiteManager, localSiteUrl } = require('./runtime/site-manager');
const { buildAccount, publicAccount } = require('./remote/accounts');
const { SyncManager } = require('./remote/sync-manager');
const { SiteTools } = require('./runtime/site-tools');
const { STATE_FILE, legacyUserDataCandidates, migrateLegacyUserData } = require('./legacy-migration');
const { MENU_IDS, buildMenuTemplate, buildSiteContextTemplate } = require('./app-menu');
const { THEMES, normalizeTheme, themeById } = require('./themes');
const { MIN_SIZE, captureBounds, restoreBounds } = require('./window-state');
const { Updater } = require('./updater');
const { ControlClient, loadControlConfig } = require('./control/control-client');
const { deviceInfo, accountsForControl, sitesForControl } = require('./control/device-info');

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
let siteTools;
let controlClient;
let updater;
let mainWindow;
let tray = null;
let isQuitting = false;
let isWiping = false;

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// A system-tray icon so Brain Press can keep running (local sites, background
// pulls and pushes) after the window is closed.
function ensureTray() {
  if (tray) return tray;
  const image = nativeImage.createFromPath(path.join(app.getAppPath(), 'assets', 'tray-icon.png'));
  tray = new Tray(image);
  tray.setToolTip('Brain Press');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Brain Press', click: () => showMainWindow() },
    { type: 'separator' },
    { label: 'Quit Brain Press', click: () => app.quit() }
  ]));
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  return tray;
}

function hideToTray() {
  ensureTray();
  mainWindow.hide();
}

// Asks, on the first accidental close, whether to keep running in the tray or
// quit; the choice can be remembered.
async function handleCloseRequest() {
  if (state.closeAction === 'tray') return hideToTray();
  if (state.closeAction === 'quit') return app.quit();
  const { response, checkboxChecked } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Minimize to tray', 'Quit', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    title: 'Close Brain Press',
    message: 'Keep Brain Press running in the background?',
    detail: 'Minimize to the system tray to keep local sites and any running pulls or pushes going, or quit completely. You can always quit from the tray icon.',
    checkboxLabel: "Remember my choice (don't ask again)",
    noLink: true
  });
  if (response === 2) return;
  const action = response === 0 ? 'tray' : 'quit';
  if (checkboxChecked) { state.closeAction = action; saveState(); }
  if (action === 'tray') hideToTray();
  else app.quit();
}

// Wraps a cPanel action so the company dashboard must approve this computer
// first, and so the action (and its result) is reported to the dashboard.
async function guarded(action, detail, run) {
  if (controlClient?.enabled) await controlClient.requireApproval(action);
  try {
    const result = await run();
    controlClient?.logEvent({ type: 'action', action, detail, outcome: 'ok' });
    return result;
  } catch (error) {
    controlClient?.logEvent({ type: 'action', action, detail, outcome: 'error', message: error.message });
    runtimeManager?.logger?.warn?.('operation-failed', { action, ...detail, message: error.message });
    throw error;
  }
}

// Remote "clean wipe": deletes only Brain Press's own data on this computer —
// the local site folders, the app-data tree (local databases, encrypted
// credentials, backups, logs, config), and the saved accounts file. It never
// touches the employee's other files. Runtimes are stopped first so database
// files are not locked, and the server is told before the identity is deleted.
async function performWipe() {
  if (isWiping) return;
  isWiping = true;
  const removed = [];
  try {
    await controlClient?.confirmCommand('wipe').catch(() => {});
    try { await runtimeManager?.stopAll(); } catch {}
    const targets = [
      ...state.sites.map((site) => site.folderPath).filter(Boolean),
      runtimeManager?.paths?.root,
      stateFile()
    ].filter(Boolean);
    for (const target of targets) {
      try {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      } catch (error) {
        runtimeManager?.logger?.warn?.('control-wipe-target-failed', { target, message: error.message });
      }
    }
  } finally {
    runtimeManager?.logger?.warn?.('control-wipe-done', { count: removed.length });
    // Relaunch clean: a fresh enrollment will show the wiped machine come back.
    app.relaunch();
    app.exit(0);
  }
}

function siteDetail(site) {
  return site?.remote
    ? { site: site.name, host: site.remote.host, account: site.remote.username, remotePath: site.remote.path }
    : { site: site?.name };
}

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
  state.theme = normalizeTheme(state.theme);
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

const TITLE_BAR_HEIGHT = 40;

function titleBarOverlay(themeId) {
  return { ...themeById(themeId).titleBar, height: TITLE_BAR_HEIGHT };
}

function createWindow() {
  const theme = themeById(state.theme);
  const { bounds, maximized } = restoreBounds(state.window, screen.getAllDisplays().map((display) => display.workArea));
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    backgroundColor: theme.background,
    title: 'Brain Press',
    // The page draws the title bar; Windows keeps its own minimize, maximize,
    // and close buttons on the right, coloured to match the theme.
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(theme.id),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  mainWindow.once('ready-to-show', () => {
    if (maximized) mainWindow.maximize();
    mainWindow.show();
  });

  // Bounds are saved only after the user moves or resizes the window. Saving
  // on every close would let Windows' DPI rounding grow the window a few
  // pixels per launch.
  let boundsTimer;
  const rememberBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
      state.window = captureBounds(mainWindow);
      saveState();
    }, 400);
  };
  for (const event of ['resized', 'moved', 'maximize', 'unmaximize']) mainWindow.on(event, rememberBounds);
  mainWindow.on('close', (event) => {
    if (boundsTimer) {
      clearTimeout(boundsTimer);
      if (!mainWindow.isMinimized() && !mainWindow.isFullScreen()) {
        state.window = captureBounds(mainWindow);
        saveState();
      }
    }
    // Unless the app is really quitting, closing the window offers to keep
    // Brain Press running in the tray instead.
    if (!isQuitting) {
      event.preventDefault();
      handleCloseRequest();
    }
  });

  const contents = mainWindow.webContents;
  // The window only ever shows the app itself. Links open in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('context-menu', (_event, params) => {
    const template = params.isEditable
      ? [
          { role: 'undo', enabled: params.editFlags.canUndo }, { role: 'redo', enabled: params.editFlags.canRedo }, { type: 'separator' },
          { role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy },
          { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' }
        ]
      : params.selectionText.trim() ? [{ role: 'copy' }] : null;
    if (template) Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));
}

// --- Application menu
let menuContext = { view: 'accounts', site: null };

function sendCommand(command, siteId = null) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('brainpress:command', { command, siteId });
}

function openInShell(target) {
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target);
}

function docsPath() {
  const root = app.isPackaged ? path.join(process.resourcesPath, 'docs') : path.join(app.getAppPath());
  return path.join(root, 'README.md');
}

async function showAbout() {
  const runtime = runtimeManager?.initialized ? await runtimeManager.getStatus().catch(() => null) : null;
  const manifest = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(runtimeManager.runtimeRoot, 'runtime-manifest.json'), 'utf8')); } catch { return {}; }
  })();
  const bundled = (name) => manifest.runtimes?.find((entry) => entry.name === name)?.version;
  manifest.phpVersion = bundled('php');
  manifest.mariadbVersion = bundled('mariadb');
  await dialog.showMessageBox(mainWindow, {
    type: 'none',
    title: 'About Brain Press',
    message: `Brain Press ${app.getVersion()}`,
    detail: [
      'Brain Press by Muhammad Wasif',
      'Pull WordPress sites from cPanel, work on them locally, and push them back safely.',
      '',
      `PHP ${runtime?.php?.version || manifest.phpVersion || '—'} · MariaDB ${manifest.mariadbVersion || '—'} · WordPress ${manifest.wordpressVersion || '—'}`,
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node.js ${process.versions.node}`,
      '',
      'Open source under the MIT License. Bundled runtimes keep their own licenses.'
    ].join('\n'),
    buttons: ['OK'],
    noLink: true
  });
}

function setTheme(themeId) {
  state.theme = normalizeTheme(themeId);
  saveState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    const theme = themeById(state.theme);
    mainWindow.setBackgroundColor(theme.background);
    mainWindow.setTitleBarOverlay(titleBarOverlay(theme.id));
    mainWindow.webContents.send('brainpress:theme', theme.id);
  }
  updateMenu();
  return state.theme;
}

function updateMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate({
    context: menuContext,
    theme: normalizeTheme(state.theme),
    themes: THEMES,
    isDev: !app.isPackaged,
    send: sendCommand,
    actions: {
      quit: () => app.quit(),
      setTheme,
      openWorkspace: () => openInShell(state.workspacePath),
      openDocs: () => shell.openPath(docsPath()),
      openLogs: () => openInShell(runtimeManager.paths.logs),
      openData: () => openInShell(runtimeManager.paths.root),
      checkForUpdates: () => {
        sendCommand('view:settings');
        updater?.check({ byHand: true });
      },
      about: () => showAbout()
    }
  })));
}

function sendProgress(opId, operation, event) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('brainpress:progress', { opId, operation, ...event });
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
    control: controlClient ? controlClient.snapshot() : { enabled: false },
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

  // --- Window chrome: title bar menus, context menus, theme, status
  ipcMain.on('settings:theme-sync', (event) => { event.returnValue = normalizeTheme(state.theme); });
  ipcMain.handle('settings:set-theme', (_event, themeId) => setTheme(String(themeId || '')));
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), themes: THEMES.map(({ id, label, description, mode }) => ({ id, label, description, mode })) }));

  // --- Updates
  ipcMain.handle('update:status', () => updater.snapshot());
  ipcMain.handle('update:check', () => updater.check({ byHand: true }));
  ipcMain.handle('update:install', async () => {
    // Installing must not interrupt a pull or push.
    if (syncManager?.busy()) throw new Error('A pull or push is still running. The update will install when it finishes, or when you next quit Brain Press.');
    if (updater.snapshot().status !== 'ready') throw new Error('No update is ready to install yet.');
    // Stop the local servers before the installer replaces the files, or
    // MariaDB and PHP would still be running while it does. isQuitting is set
    // first so the before-quit handler does not repeat this shutdown.
    isQuitting = true;
    try {
      controlClient?.stop();
      updater.stop();
      syncManager?.close();
      await runtimeManager.stopAll();
    } catch (error) {
      runtimeManager?.logger?.warn?.('update-shutdown-failed', { message: error.message });
    }
    return updater.installNow();
  });

  ipcMain.handle('menu:popup', (_event, name, x, y) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(MENU_IDS[name]);
    if (!item?.submenu) return;
    item.submenu.popup({ window: mainWindow, x: Math.round(Number(x) || 0), y: Math.round(Number(y) || TITLE_BAR_HEIGHT) });
  });

  ipcMain.handle('menu:context', (_event, context) => {
    const site = context?.site && typeof context.site === 'object'
      ? { id: String(context.site.id || ''), running: Boolean(context.site.running), linked: Boolean(context.site.linked), publishable: Boolean(context.site.publishable) }
      : null;
    menuContext = { view: ['accounts', 'sites', 'settings'].includes(context?.view) ? context.view : 'accounts', site };
    updateMenu();
  });

  ipcMain.handle('menu:site', (_event, siteId, x, y) => {
    const site = state.sites.find((entry) => entry.id === siteId);
    if (!site) return;
    const running = runtimeManager.php.getSiteStatus(site.id).running;
    const position = Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : {};
    Menu.buildFromTemplate(buildSiteContextTemplate({ id: site.id, running, linked: Boolean(site.remote), publishable: !site.remote && state.accounts.length > 0 }, sendCommand)).popup({ window: mainWindow, ...position });
  });

  ipcMain.handle('runtime:status', async () => {
    if (!runtimeManager?.initialized) return { database: { running: false }, starting: true };
    // Polled every few seconds, so it checks the process without running a query.
    const server = runtimeManager.database.server;
    return { database: { running: Boolean(server && server.exitCode === null), port: runtimeManager.database.port || null } };
  });

  ipcMain.handle('database:start', async () => {
    await runtimeManager.initialize();
    await runtimeManager.database.start();
    return { running: true, port: runtimeManager.database.port };
  });

  ipcMain.handle('workspace:open', async () => {
    const error = await openInShell(state.workspacePath);
    if (error) throw new Error(error);
  });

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
    if (next.type === 'connector') {
      // The FTP password, plus a generated per-account connector secret the app
      // uploads to each live site so the connector can verify its requests.
      if (secret) runtimeManager.credentialStore.set(next.credentialId, secret);
      else if (isNew) throw new Error('Enter the FTP password for this live account.');
      runtimeManager.credentialStore.getOrCreate(next.connectorSecretId, () => crypto.randomBytes(32).toString('hex'));
    } else {
      if (secret) runtimeManager.credentialStore.set(next.credentialId, secret);
      else if (isNew && next.authType === 'password') throw new Error('Enter the cPanel password for this account.');
      if (!isNew && input.authType !== undefined && next.authType === 'key' && !secret) {
        try { runtimeManager.credentialStore.delete(next.credentialId); } catch {}
      }
    }
    state.accounts = [...state.accounts.filter((account) => account.id !== next.id), next];
    saveState();
    syncManager.forgetAccount(next.id);
    return { ...(await publicState()), savedAccountId: next.id };
  });

  ipcMain.handle('account:delete', async (_event, accountId) => {
    const account = requireAccount(accountId);
    syncManager.forgetAccount(account.id);
    for (const key of [account.credentialId, account.connectorSecretId].filter(Boolean)) {
      try { runtimeManager.credentialStore.delete(key); } catch {}
    }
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
    const discovery = await guarded('discover', { account: account.username, host: account.host },
      () => syncManager.discover(account.id));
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
    const result = await guarded('pull', { account: account.username, host: account.host, remotePath: String(request?.path || '') },
      () => syncManager.pull({
        accountId: account.id,
        remotePath: String(request?.path || ''),
        name: String(request?.name || '').trim(),
        includeUploads: request?.includeUploads !== false,
        workspacePath: state.workspacePath,
        onProgress: (event) => sendProgress(request?.opId, 'pull', event)
      }));
    return { ...(await publicState()), selectedSiteId: result.site.id, warnings: result.warnings };
  });

  ipcMain.handle('site:refresh', async (_event, siteId, options) => {
    const site = requireSite(siteId);
    const result = await guarded('refresh', siteDetail(site), () => syncManager.refresh(site, {
      includeFiles: options?.includeFiles !== false,
      onProgress: (event) => sendProgress(options?.opId, 'refresh', event)
    }));
    return { ...(await publicState()), warnings: result.warnings };
  });

  ipcMain.handle('site:set-live-target', async (_event, siteId, form) => {
    const account = requireAccount(form?.accountId);
    syncManager.setLiveTarget(requireSite(siteId), {
      accountId: account.id,
      remotePath: String(form?.remotePath || ''),
      liveUrl: String(form?.liveUrl || '')
    });
    return publicState();
  });

  ipcMain.handle('site:clear-live-target', async (_event, siteId) => {
    syncManager.clearLiveTarget(requireSite(siteId));
    return publicState();
  });

  ipcMain.handle('site:push-preview', async (_event, siteId) => syncManager.pushPreview(requireSite(siteId)));

  ipcMain.handle('site:push', async (_event, siteId, options) => {
    const site = requireSite(siteId);
    const scopes = options?.scopes || {};
    const chosen = { database: Boolean(scopes.database), themes: Boolean(scopes.themes), plugins: Boolean(scopes.plugins), uploads: Boolean(scopes.uploads), core: Boolean(scopes.core) };
    const target = options?.target === 'live' ? 'live' : 'dev';
    const detail = target === 'live' && site.liveTarget
      ? { site: site.name, host: site.liveTarget.host, account: site.liveTarget.username, remotePath: site.liveTarget.path }
      : siteDetail(site);
    const result = await guarded('push', { ...detail, target, scopes: Object.keys(chosen).filter((key) => chosen[key]) },
      () => syncManager.push(site, {
        scopes: chosen,
        target,
        confirmation: String(options?.confirmation || ''),
        acknowledgeDrift: options?.acknowledgeDrift === true,
        onProgress: (event) => sendProgress(options?.opId, 'push', event)
      }));
    return { ...(await publicState()), backup: result.backup, warnings: result.warnings };
  });

  ipcMain.handle('remote:publish-targets', async (_event, accountId, remotePath) => syncManager.publishTargets(requireAccount(accountId).id, remotePath ? String(remotePath) : null));

  ipcMain.handle('site:publish', async (_event, siteId, options) => {
    const database = options?.database?.mode === 'existing'
      ? { mode: 'existing', name: String(options.database.name || '').trim(), user: String(options.database.user || '').trim(), password: String(options.database.password || '') }
      : { mode: 'create' };
    const result = await syncManager.publish(requireSite(siteId), {
      accountId: requireAccount(options?.accountId).id,
      path: String(options?.path || ''),
      url: String(options?.url || '').trim(),
      database,
      confirmation: String(options?.confirmation || ''),
      onProgress: (event) => sendProgress(options?.opId, 'publish', event)
    });
    refreshSites();
    return { ...(await publicState()), database: result.database, warnings: result.warnings };
  });

  ipcMain.handle('site:restore', async (_event, siteId, backupId, confirmation, opId) => {
    const site = requireSite(siteId);
    await guarded('restore', { ...siteDetail(site), backupId: String(backupId || '') },
      () => syncManager.restore(site, String(backupId || ''), {
        confirmation: String(confirmation || ''),
        onProgress: (event) => sendProgress(opId, 'restore', event)
      }));
    return publicState();
  });

  // --- Per-site tools: PHP and WordPress versions, admin login, plugins
  ipcMain.handle('site:php-versions', async () => {
    await runtimeManager.initialize();
    return runtimeManager.listPhpRuntimes().map(({ minor, version, isDefault }) => ({ minor, version, isDefault }));
  });

  ipcMain.handle('site:set-php', async (_event, siteId, minor) => {
    await siteManager.setPhpVersion(requireSite(siteId), String(minor || ''));
    return publicState();
  });

  ipcMain.handle('site:edit-php-ini', async (_event, siteId) => {
    const site = requireSite(siteId);
    await runtimeManager.initialize();
    const iniPath = runtimeManager.writeSitePhpIni(site.id, siteManager.phpRuntimeFor(site));
    const error = await shell.openPath(iniPath);
    if (error) throw new Error(error);
    return iniPath;
  });

  ipcMain.handle('site:wp-versions', async () => siteTools.listWordPressVersions());

  ipcMain.handle('site:set-wp', async (_event, siteId, version, opId) => {
    const site = requireSite(siteId);
    const backup = syncManager.localBackupPath(site.id, 'local-before-wordpress-change');
    await siteTools.setWordPressVersion(site, String(version || ''), {
      backupPath: backup,
      onProgress: (event) => sendProgress(opId, 'wordpress', event)
    });
    syncManager.pruneLocalBackups(site.id);
    return publicState();
  });

  ipcMain.handle('site:admins', async (_event, siteId) => siteTools.listAdmins(requireSite(siteId)));

  // Starts the site if needed, then opens the browser already logged in, with
  // a single-use token that expires after a minute.
  ipcMain.handle('site:login-admin', async (_event, siteId, userId) => {
    const site = requireSite(siteId);
    const { url, user } = await guarded('login-admin', siteDetail(site), async () => {
      if (!runtimeManager.php.getSiteStatus(site.id).running) await siteManager.start(site);
      return siteTools.adminLoginUrl(site, Number(userId));
    });
    await shell.openExternal(url);
    return { ...(await publicState()), user: user.login };
  });

  ipcMain.handle('site:plugins', async (_event, siteId) => siteTools.listPlugins(requireSite(siteId)));
  ipcMain.handle('site:plugin-set', async (_event, siteId, name, active) => siteTools.setPluginActive(requireSite(siteId), String(name || ''), active === true));
  ipcMain.handle('site:plugins-off', async (_event, siteId) => siteTools.deactivateAllPlugins(requireSite(siteId)));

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
  ipcMain.handle('site:git-branches', async (_event, siteId) => runtimeManager.git.branchInfo(requireSite(siteId).folderPath));
  ipcMain.handle('site:git-rename-master', async (_event, siteId) => runtimeManager.git.renameMasterToStaging(requireSite(siteId).folderPath));
  ipcMain.handle('site:git-merge-main', async (_event, siteId, options) => runtimeManager.git.mergeStagingIntoMain(requireSite(siteId).folderPath, { push: options?.push === true }));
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
  siteTools = new SiteTools({ runtime: runtimeManager, siteManager });
  try {
    const controlConfig = loadControlConfig(app.getAppPath());
    // A proxy named in the config wins; otherwise Chromium follows whatever
    // Windows is set to use, including an automatic configuration script.
    if (controlConfig.proxy) {
      session.defaultSession.setProxy({ proxyRules: controlConfig.proxy })
        .catch((error) => runtimeManager.logger?.warn?.('control-proxy-failed', { message: error.message }));
    }
    controlClient = new ControlClient({
      config: controlConfig,
      statePath: path.join(app.getPath('userData'), 'BrainPress', 'data', 'config', 'control.json'),
      // A getter, because the credential store is created during runtime
      // initialization, which runs after this client is constructed.
      credentialStore: () => runtimeManager.credentialStore,
      // Chromium's network stack, so the dashboard is reached through whatever
      // proxy Windows is set to use. Node's own fetch ignores those settings,
      // which leaves the app unable to connect on a proxied office network.
      fetchImpl: (url, options) => net.fetch(url, options),
      device: {
        info: () => deviceInfo(app, {
          accounts: accountsForControl(state.accounts),
          sites: sitesForControl(state.sites.map((site) => siteManager.toPublicSite(site)))
        })
      },
      logger: { warn: (...args) => runtimeManager.logger?.warn?.(...args) }
    });
    controlClient.onCommand = (command) => {
      if (command === 'wipe') return performWipe();
    };
  } catch (error) {
    dialog.showErrorBox('Brain Press company control is misconfigured',
      `${error.message}\n\nBrain Press will not start until the company control settings are fixed.`);
    app.exit(1);
    return;
  }
  // Automatic updates. Only a packaged build has an update address to check,
  // so a development run simply reports that updates do not apply.
  updater = new Updater({
    updater: app.isPackaged ? require('electron-updater').autoUpdater : null,
    isPackaged: app.isPackaged,
    currentVersion: app.getVersion(),
    logger: {
      info: (...args) => runtimeManager.logger?.info?.(...args),
      warn: (...args) => runtimeManager.logger?.warn?.(...args)
    },
    onChange: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('brainpress:update', snapshot);
    }
  });
  updater.start();

  syncManager = new SyncManager({
    runtime: runtimeManager,
    siteManager,
    getAccounts: () => state.accounts,
    logger: { info: (...args) => runtimeManager.logger?.info(...args), warn: (...args) => runtimeManager.logger?.warn(...args) }
  });
  updateMenu();
  runtimeManager.initialize()
    .then(() => {
      retireLegacyConnections();
      // Enroll and start heartbeats only now the credential store exists, so
      // the device secret can be created and requests can be signed.
      if (controlClient?.enabled) {
        controlClient.enroll()
          .catch((error) => runtimeManager.logger?.warn?.('control-enroll-failed', { message: error.message }));
        controlClient.startHeartbeat();
      }
    })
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
  controlClient?.stop();
  syncManager?.close();
  runtimeManager.stopAll()
    .catch((error) => console.error('Runtime shutdown failed:', error))
    .finally(() => app.quit());
});
