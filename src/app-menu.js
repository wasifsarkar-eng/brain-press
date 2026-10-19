// The application menu. The title bar draws its own File/Sites/View/Help
// buttons and opens these submenus natively; the accelerators work whether or
// not a menu is open. Commands the window handles are sent to it by name.

const MENU_IDS = Object.freeze({ file: 'menu-file', sites: 'menu-sites', view: 'menu-view', help: 'menu-help' });

// `context` is what the window reports: the selected site (or null) and whether
// it is running, linked to cPanel, and so on.
function buildMenuTemplate({ context = {}, theme, themes, isDev = false, send, actions }) {
  const site = context.site || null;
  const command = (name) => () => send(name);
  const siteItem = (label, name, accelerator, enabled = Boolean(site)) => ({ id: name, label, accelerator, enabled, click: command(name) });

  return [
    {
      id: MENU_IDS.file,
      label: 'File',
      submenu: [
        { id: 'new-site', label: 'New blank site…', accelerator: 'CmdOrCtrl+N', click: command('new-site') },
        { id: 'add-account', label: 'Add cPanel account…', accelerator: 'CmdOrCtrl+Shift+N', click: command('add-account') },
        { type: 'separator' },
        { id: 'open-workspace', label: 'Open workspace folder', accelerator: 'CmdOrCtrl+Shift+O', click: actions.openWorkspace },
        { id: 'choose-workspace', label: 'Change workspace folder…', click: command('choose-workspace') },
        { type: 'separator' },
        { id: 'quit', label: 'Quit Brain Press', accelerator: 'CmdOrCtrl+Q', click: actions.quit }
      ]
    },
    {
      id: MENU_IDS.sites,
      label: 'Sites',
      submenu: [
        siteItem('Start site', 'site:start', 'F5', Boolean(site && !site.running)),
        siteItem('Stop site', 'site:stop', 'Shift+F5', Boolean(site?.running)),
        siteItem('Restart site', 'site:restart', 'CmdOrCtrl+Shift+F5', Boolean(site?.running)),
        { type: 'separator' },
        siteItem('Open in browser', 'site:open', 'CmdOrCtrl+B', Boolean(site?.running)),
        siteItem('Login as admin', 'site:admin', 'CmdOrCtrl+Shift+L'),
        siteItem('Open site folder', 'site:folder', 'CmdOrCtrl+E'),
        { type: 'separator' },
        siteItem('Push to cPanel…', 'site:push', 'CmdOrCtrl+Shift+P', Boolean(site?.linked || site?.publishable)),
        siteItem('Update Copy from cPanel…', 'site:refresh', null, Boolean(site?.linked)),
        siteItem('Open live site', 'site:open-live', null, Boolean(site?.linked)),
        { type: 'separator' },
        siteItem('Export database…', 'site:db-export'),
        siteItem('Import database…', 'site:db-import'),
        { type: 'separator' },
        siteItem('Delete local site…', 'site:delete')
      ]
    },
    {
      id: MENU_IDS.view,
      label: 'View',
      submenu: [
        { id: 'view:accounts', label: 'cPanel accounts', type: 'radio', checked: context.view === 'accounts', accelerator: 'CmdOrCtrl+1', click: command('view:accounts') },
        { id: 'view:sites', label: 'Local sites', type: 'radio', checked: context.view === 'sites', accelerator: 'CmdOrCtrl+2', click: command('view:sites') },
        { id: 'view:settings', label: 'Settings', type: 'radio', checked: context.view === 'settings', accelerator: 'CmdOrCtrl+,', click: command('view:settings') },
        { type: 'separator' },
        { id: 'find', label: 'Find…', accelerator: 'CmdOrCtrl+F', click: command('find') },
        {
          id: 'theme',
          label: 'Theme',
          submenu: themes.map((entry) => ({
            id: `theme:${entry.id}`,
            label: entry.label,
            type: 'radio',
            checked: entry.id === theme,
            click: () => actions.setTheme(entry.id)
          }))
        },
        { type: 'separator' },
        { label: 'Reload', role: 'reload', accelerator: 'CmdOrCtrl+R' },
        { label: 'Actual size', role: 'resetZoom' },
        { label: 'Zoom in', role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
        { label: 'Zoom out', role: 'zoomOut' },
        { type: 'separator' },
        { label: 'Full screen', role: 'togglefullscreen' },
        ...(isDev ? [{ label: 'Developer tools', role: 'toggleDevTools' }] : [])
      ]
    },
    {
      id: MENU_IDS.help,
      label: 'Help',
      submenu: [
        { id: 'docs', label: 'Documentation', accelerator: 'F1', click: actions.openDocs },
        { id: 'logs', label: 'Open logs folder', click: actions.openLogs },
        { id: 'data', label: 'Open data folder', click: actions.openData },
        { type: 'separator' },
        { id: 'check-updates', label: 'Check for updates…', click: actions.checkForUpdates },
        { id: 'about', label: 'About Brain Press', click: actions.about }
      ]
    }
  ];
}

// Right-click menu for one site row.
function buildSiteContextTemplate(site, send) {
  const command = (name) => () => send(name, site.id);
  return [
    site.running
      ? { label: 'Stop site', click: command('site:stop') }
      : { label: 'Start site', click: command('site:start') },
    { label: 'Restart site', enabled: Boolean(site.running), click: command('site:restart') },
    { label: 'Open in browser', enabled: Boolean(site.running), click: command('site:open') },
    { label: 'Login as admin', click: command('site:admin') },
    { label: 'Open site folder', click: command('site:folder') },
    { type: 'separator' },
    { label: 'Change PHP version…', click: command('site:php') },
    { label: 'Change WordPress version…', click: command('site:wordpress') },
    { type: 'separator' },
    { label: 'Push to cPanel…', enabled: Boolean(site.linked || site.publishable), click: command('site:push') },
    { label: 'Update Copy from cPanel…', enabled: Boolean(site.linked), click: command('site:refresh') },
    { label: 'Open live site', enabled: Boolean(site.linked), click: command('site:open-live') },
    { type: 'separator' },
    { label: 'Export database…', click: command('site:db-export') },
    { label: 'Import database…', click: command('site:db-import') },
    { type: 'separator' },
    { label: 'Delete local site…', click: command('site:delete') }
  ];
}

module.exports = { MENU_IDS, buildMenuTemplate, buildSiteContextTemplate };
