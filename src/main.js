const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { RuntimeManager } = require('./runtime/runtime-manager');
const { SiteManager, localSiteUrl } = require('./runtime/site-manager');
const { buildConnection } = require('./runtime/connections');

const stateFile = () => path.join(app.getPath('userData'), 'pressdock.json');
let state = { workspacePath: '', sites: [], connections: [] };
let runtimeManager;
let siteManager;
let isQuitting = false;

function saveState() {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2));
}

function loadState() {
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch {
    // A missing or unreadable state file starts with a fresh local workspace.
  }
  if (!state.workspacePath) {
    state.workspacePath = path.join(app.getPath('documents'), 'PressDock');
  }
  fs.mkdirSync(state.workspacePath, { recursive: true });
  saveState();
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#f4f6f3',
    title: 'PressDock',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.loadFile(path.join(__dirname, '..', 'index.html'));
}

function requireSite(siteId) {
  const site = state.sites.find((entry) => entry.id === siteId);
  if (!site || !fs.existsSync(site.folderPath)) throw new Error('That site folder could not be found.');
  return site;
}

function refreshSites() {
  state.sites = siteManager.list(state.workspacePath);
  saveState();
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
  return { ...state, runtime };
}

function registerHandlers() {
  ipcMain.handle('app:get-state', publicState);

  ipcMain.handle('workspace:choose', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return publicState();
    state.workspacePath = result.filePaths[0];
    saveState();
    refreshSites();
    return publicState();
  });

  ipcMain.handle('site:create', async (_event, rawName) => {
    const site = await siteManager.create({
      workspacePath: state.workspacePath,
      name: String(rawName || ''),
      initializeGit: true
    });
    refreshSites();
    return { ...(await publicState()), createdSiteId: site.id };
  });

  ipcMain.handle('site:start', async (_event, siteId) => {
    const site = requireSite(siteId);
    await siteManager.start(site);
    refreshSites();
    return publicState();
  });

  ipcMain.handle('site:stop', async (_event, siteId) => {
    const site = requireSite(siteId);
    await siteManager.stop(site);
    refreshSites();
    return publicState();
  });

  ipcMain.handle('site:restart', async (_event, siteId) => {
    const site = requireSite(siteId);
    await siteManager.restart(site);
    refreshSites();
    return publicState();
  });

  ipcMain.handle('runtime:get-status', async () => runtimeManager.getStatus());

  ipcMain.handle('connection:save', async (_event, rawConnection) => {
    const connections = Array.isArray(state.connections) ? state.connections : [];
    const next = buildConnection(rawConnection || {}, connections);

    if (rawConnection?.cpanelPassword) {
      runtimeManager.credentialStore.set(next.cpanel.credentialId, String(rawConnection.cpanelPassword));
    }
    if (rawConnection?.sshPassphrase) {
      runtimeManager.credentialStore.set(next.ssh.credentialId, String(rawConnection.sshPassphrase));
    }

    state.connections = [...connections.filter((entry) => entry.id !== next.id), next];
    saveState();
    return publicState();
  });

  // Remote validation, cPanel discovery, and deployment are intentionally not
  // exposed to the window until they are backed by real SSH/cPanel clients.

  ipcMain.handle('runtime:stop-all', async () => {
    await runtimeManager.stopAll();
    refreshSites();
    return publicState();
  });

  ipcMain.handle('site:git-status', async (_event, siteId) => {
    const site = requireSite(siteId);
    return runtimeManager.git.status(site.folderPath);
  });

  ipcMain.handle('site:git-connect', async (_event, siteId, rawUrl) => {
    const site = requireSite(siteId);
    await runtimeManager.git.connectRemote(site.folderPath, rawUrl);
    refreshSites();
    return publicState();
  });

  ipcMain.handle('site:git-commit', async (_event, siteId, rawMessage) => {
    const site = requireSite(siteId);
    return runtimeManager.git.commit(site.folderPath, rawMessage);
  });

  ipcMain.handle('site:git-push', async (_event, siteId) => {
    const site = requireSite(siteId);
    return runtimeManager.git.push(site.folderPath);
  });

  ipcMain.handle('site:git-pull', async (_event, siteId) => {
    const site = requireSite(siteId);
    return runtimeManager.git.pull(site.folderPath);
  });

  ipcMain.handle('site:open-folder', async (_event, siteId) => {
    const site = requireSite(siteId);
    const error = await shell.openPath(site.folderPath);
    if (error) throw new Error(error);
  });

  ipcMain.handle('site:open-url', async (_event, siteId) => {
    const site = requireSite(siteId);
    await shell.openExternal(localSiteUrl(site));
  });
}

app.whenReady().then(() => {
  loadState();
  runtimeManager = new RuntimeManager({
    userDataPath: app.getPath('userData'),
    resourcesPath: app.isPackaged ? process.resourcesPath : app.getAppPath(),
    isPackaged: app.isPackaged,
    safeStorage
  });
  siteManager = new SiteManager({
    runtime: runtimeManager,
    gitInit: (folderPath) => runtimeManager.git.init(folderPath)
  });
  runtimeManager.initialize().catch((error) => {
    state.runtimeError = error.message;
    saveState();
  });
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
  runtimeManager.stopAll()
    .catch((error) => console.error('Runtime shutdown failed:', error))
    .finally(() => app.quit());
});