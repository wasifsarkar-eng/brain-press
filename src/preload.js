const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  const handler = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('brainpress', {
  // Read synchronously once, so the first paint already uses the saved theme.
  initialTheme: ipcRenderer.sendSync('settings:theme-sync'),
  getInfo: () => ipcRenderer.invoke('app:info'),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (listener) => subscribe('brainpress:update', listener),
  setTheme: (themeId) => ipcRenderer.invoke('settings:set-theme', themeId),
  onTheme: (listener) => subscribe('brainpress:theme', listener),
  onCommand: (listener) => subscribe('brainpress:command', listener),
  popupMenu: (name, x, y) => ipcRenderer.invoke('menu:popup', name, x, y),
  setMenuContext: (context) => ipcRenderer.invoke('menu:context', context),
  siteContextMenu: (siteId, x, y) => ipcRenderer.invoke('menu:site', siteId, x, y),
  runtimeStatus: () => ipcRenderer.invoke('runtime:status'),
  startDatabase: () => ipcRenderer.invoke('database:start'),

  getState: () => ipcRenderer.invoke('app:get-state'),
  chooseWorkspace: () => ipcRenderer.invoke('workspace:choose'),
  openWorkspaceFolder: () => ipcRenderer.invoke('workspace:open'),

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
  setLiveTarget: (id, form) => ipcRenderer.invoke('site:set-live-target', id, form),
  clearLiveTarget: (id) => ipcRenderer.invoke('site:clear-live-target', id),
  pushPreview: (id) => ipcRenderer.invoke('site:push-preview', id),
  pushSite: (id, options) => ipcRenderer.invoke('site:push', id, options),
  publishTargets: (accountId, remotePath) => ipcRenderer.invoke('remote:publish-targets', accountId, remotePath),
  publishSite: (id, options) => ipcRenderer.invoke('site:publish', id, options),
  restoreBackup: (id, backupId, confirmation, opId) => ipcRenderer.invoke('site:restore', id, backupId, confirmation, opId),
  onProgress: (listener) => subscribe('brainpress:progress', listener),

  phpVersions: () => ipcRenderer.invoke('site:php-versions'),
  setPhpVersion: (id, minor) => ipcRenderer.invoke('site:set-php', id, minor),
  editPhpIni: (id) => ipcRenderer.invoke('site:edit-php-ini', id),
  wordpressVersions: () => ipcRenderer.invoke('site:wp-versions'),
  setWordPressVersion: (id, version, opId) => ipcRenderer.invoke('site:set-wp', id, version, opId),
  listAdmins: (id) => ipcRenderer.invoke('site:admins', id),
  loginAsAdmin: (id, userId) => ipcRenderer.invoke('site:login-admin', id, userId),
  listPlugins: (id) => ipcRenderer.invoke('site:plugins', id),
  setPluginActive: (id, name, active) => ipcRenderer.invoke('site:plugin-set', id, name, active),
  deactivateAllPlugins: (id) => ipcRenderer.invoke('site:plugins-off', id),

  enableGit: (id) => ipcRenderer.invoke('site:git-enable', id),
  gitStatus: (id) => ipcRenderer.invoke('site:git-status', id),
  connectGit: (id, url) => ipcRenderer.invoke('site:git-connect', id, url),
  commit: (id, message) => ipcRenderer.invoke('site:git-commit', id, message),
  gitBranches: (id) => ipcRenderer.invoke('site:git-branches', id),
  renameMasterToStaging: (id) => ipcRenderer.invoke('site:git-rename-master', id),
  mergeStagingIntoMain: (id, options) => ipcRenderer.invoke('site:git-merge-main', id, options),
  push: (id) => ipcRenderer.invoke('site:git-push', id),
  pull: (id) => ipcRenderer.invoke('site:git-pull', id)
});
