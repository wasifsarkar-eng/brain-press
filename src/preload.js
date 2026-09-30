const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pressdock', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  chooseWorkspace: () => ipcRenderer.invoke('workspace:choose'),
  createSite: (name) => ipcRenderer.invoke('site:create', name),
  startSite: (id) => ipcRenderer.invoke('site:start', id),
  stopSite: (id) => ipcRenderer.invoke('site:stop', id),
  restartSite: (id) => ipcRenderer.invoke('site:restart', id),
  getRuntimeStatus: () => ipcRenderer.invoke('runtime:get-status'),
  stopRuntime: () => ipcRenderer.invoke('runtime:stop-all'),
  gitStatus: (id) => ipcRenderer.invoke('site:git-status', id),
  connectGit: (id, url) => ipcRenderer.invoke('site:git-connect', id, url),
  commit: (id, message) => ipcRenderer.invoke('site:git-commit', id, message),
  push: (id) => ipcRenderer.invoke('site:git-push', id),
  pull: (id) => ipcRenderer.invoke('site:git-pull', id),
  openFolder: (id) => ipcRenderer.invoke('site:open-folder', id),
  openUrl: (id) => ipcRenderer.invoke('site:open-url', id),
  saveConnection: (connection) => ipcRenderer.invoke('connection:save', connection)
});