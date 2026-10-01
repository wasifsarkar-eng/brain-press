const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('brainpress', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  chooseWorkspace: () => ipcRenderer.invoke('workspace:choose'),

  createSite: (name) => ipcRenderer.invoke('site:create', name),
  startSite: (id) => ipcRenderer.invoke('site:start', id),
  stopSite: (id) => ipcRenderer.invoke('site:stop', id),
  restartSite: (id) => ipcRenderer.invoke('site:restart', id),
  openFolder: (id) => ipcRenderer.invoke('site:open-folder', id),
  openUrl: (id) => ipcRenderer.invoke('site:open-url', id),
  openLiveUrl: (id) => ipcRenderer.invoke('site:open-live-url', id),
  deleteSite: (id, confirmation) => ipcRenderer.invoke('site:delete', id, confirmation),
  exportDatabase: (id) => ipcRenderer.invoke('site:db-export', id),
  importDatabase: (id) => ipcRenderer.invoke('site:db-import', id),
  openBackups: (id) => ipcRenderer.invoke('site:open-backups', id),

  saveAccount: (form) => ipcRenderer.invoke('account:save', form),
  deleteAccount: (id) => ipcRenderer.invoke('account:delete', id),
  testAccount: (id) => ipcRenderer.invoke('account:test', id),
  trustAccount: (id, fingerprint) => ipcRenderer.invoke('account:trust', id, fingerprint),
  discoverProjects: (id) => ipcRenderer.invoke('account:discover', id),
  chooseKeyFile: () => ipcRenderer.invoke('account:choose-key'),

  inspectProject: (accountId, remotePath) => ipcRenderer.invoke('remote:inspect', accountId, remotePath),
  pullProject: (request) => ipcRenderer.invoke('remote:pull', request),
  refreshSite: (id, options) => ipcRenderer.invoke('site:refresh', id, options),
  pushPreview: (id) => ipcRenderer.invoke('site:push-preview', id),
  pushSite: (id, options) => ipcRenderer.invoke('site:push', id, options),
  restoreBackup: (id, backupId, confirmation) => ipcRenderer.invoke('site:restore', id, backupId, confirmation),
  onProgress: (listener) => {
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('brainpress:progress', handler);
    return () => ipcRenderer.removeListener('brainpress:progress', handler);
  },

  enableGit: (id) => ipcRenderer.invoke('site:git-enable', id),
  gitStatus: (id) => ipcRenderer.invoke('site:git-status', id),
  connectGit: (id, url) => ipcRenderer.invoke('site:git-connect', id, url),
  commit: (id, message) => ipcRenderer.invoke('site:git-commit', id, message),
  push: (id) => ipcRenderer.invoke('site:git-push', id),
  pull: (id) => ipcRenderer.invoke('site:git-pull', id)
});
