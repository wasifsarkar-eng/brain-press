const bridge = window.brainpress;
const $ = (selector, root = document) => root.querySelector(selector);

// Applied before the first paint, so the window never flashes another theme.
document.documentElement.dataset.theme = bridge.initialTheme || 'modern-dark';

// Lucide-style line icons (24×24, stroked), drawn inline so no files are fetched.
const ICON_PATHS = {
  brain: '<path d="M12 5a3 3 0 0 0-5.6-1.5A3.5 3.5 0 0 0 3 7.5a3.5 3.5 0 0 0 .6 5A3.5 3.5 0 0 0 7 19a3 3 0 0 0 5 1z"/><path d="M12 5a3 3 0 0 1 5.6-1.5A3.5 3.5 0 0 1 21 7.5a3.5 3.5 0 0 1-.6 5A3.5 3.5 0 0 1 17 19a3 3 0 0 1-5 1z"/><path d="M12 5v15"/><path d="M8 10h1.5M14.5 14H16"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  settings: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
  branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  merge: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  wordpress: '<circle cx="12" cy="12" r="10"/><path d="M3.5 8.5 8.5 20"/><path d="m6 8 4.5 12L14 10"/><path d="M5 8h4M11 8h4"/><path d="m13.5 8 4 11 2-6.5"/>'
};

function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((element) => {
    if (element.dataset.iconDone === element.dataset.icon) return;
    element.innerHTML = icon(element.dataset.icon);
    element.dataset.iconDone = element.dataset.icon;
  });
}

const ui = {
  sites: $('#sites-list'),
  detail: $('#site-detail'),
  empty: $('#empty-state'),
  accounts: $('#accounts-list'),
  accountsEmpty: $('#accounts-empty'),
  projects: $('#projects-panel'),
  search: $('#search'),
  toast: $('#toast'),
  dialog: $('#action-dialog'),
  dialogForm: $('#action-form'),
  progress: $('#progress-dialog'),
  activity: $('#activity')
};

let state = { workspacePath: '', sites: [], accounts: [], runtime: null };
let appInfo = { version: '', themes: [] };
let view = 'accounts';
let selectedSiteId = null;
let selectedAccountId = null;
let searchQuery = '';
let showFolders = false;
let siteBusy = false;
let gitBusyMessage = '';
let toastTimer;
let databaseStatus = { running: false, port: null };
const discoveries = new Map();
const SITE_ACTIONS = new Set(['start', 'stop', 'restart']);
const VIEW_TITLES = { accounts: 'cPanel accounts', sites: 'Local sites', settings: 'Settings' };
const PUSH_SCOPE_LABELS = {
  database: ['Database', 'Posts, pages, settings, and users. Overwrites the live database.'],
  themes: ['Themes', 'wp-content/themes'],
  plugins: ['Plugins', 'wp-content/plugins and mu-plugins'],
  uploads: ['Uploads', 'wp-content/uploads (media library files)'],
  core: ['WordPress core and other files', 'wp-admin, wp-includes, and root files. wp-config.php and .htaccess are never pushed.']
};

// ---------- helpers
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function notify(message, isError = false) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.classList.toggle('is-error', isError);
  ui.toast.classList.add('is-visible');
  toastTimer = setTimeout(() => ui.toast.classList.remove('is-visible'), isError ? 6000 : 3500);
}

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function siteUrl(site) {
  return `http://localhost:${site.port}`;
}

function selectedSite() {
  return state.sites.find((site) => site.id === selectedSiteId);
}

function selectedAccount() {
  return state.accounts.find((account) => account.id === selectedAccountId);
}

function accountForSite(site) {
  if (!site.remote) return null;
  return state.accounts.find((account) => account.id === site.remote.accountId)
    || state.accounts.find((account) => account.host === site.remote.host && account.username === site.remote.username)
    || null;
}

function applyState(next) {
  if (!next) return;
  state = { ...state, ...next };
  if (next.selectedSiteId) selectedSiteId = next.selectedSiteId;
  if (!state.sites.some((site) => site.id === selectedSiteId)) selectedSiteId = state.sites[0]?.id || null;
  if (!state.accounts.some((account) => account.id === selectedAccountId)) selectedAccountId = state.accounts[0]?.id || null;
}

// ---------- dialogs
let dialogHandler = null;
let dialogResolve = null;

// Opens the shared dialog. onSubmit receives the form; it can throw to show an
// inline error and keep the dialog open, or return a value to close it.
function openDialog({ kicker, title, body, submitLabel = 'Continue', danger = false, hideSubmit = false, onSubmit, onOpen }) {
  if (ui.dialog.open || dialogResolve) closeDialog(null);
  $('#action-kicker').textContent = kicker;
  $('#action-title').textContent = title;
  $('#action-body').innerHTML = body;
  const error = $('#action-error');
  error.hidden = true;
  error.textContent = '';
  const submit = $('#action-submit');
  submit.textContent = submitLabel;
  submit.hidden = hideSubmit;
  submit.disabled = false;
  submit.classList.toggle('button-danger', danger);
  submit.classList.toggle('button-primary', !danger);
  dialogHandler = onSubmit || (() => true);
  ui.dialog.showModal();
  onOpen?.($('#action-body'));
  const first = $('#action-body input:not([type=hidden]):not([type=checkbox]):not([disabled]), #action-body select');
  (first || submit).focus();
  return new Promise((resolve) => { dialogResolve = resolve; });
}

function closeDialog(value = null) {
  const resolve = dialogResolve;
  dialogResolve = null;
  dialogHandler = null;
  if (ui.dialog.open) ui.dialog.close();
  resolve?.(value);
}

function showDialogError(message) {
  const error = $('#action-error');
  error.textContent = cleanIpcError(message);
  error.hidden = false;
}

function setDialogBody(body) {
  $('#action-body').innerHTML = body;
}

ui.dialogForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!dialogHandler) return;
  const submit = $('#action-submit');
  submit.disabled = true;
  try {
    const value = await dialogHandler(ui.dialogForm);
    closeDialog(value === undefined ? true : value);
  } catch (error) {
    showDialogError(error.message);
  } finally {
    submit.disabled = false;
  }
});
document.querySelectorAll('[data-dialog-close]').forEach((button) => button.addEventListener('click', () => closeDialog(null)));
ui.dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDialog(null);
});

// Electron prefixes errors from the main process with
// "Error invoking remote method 'site:push': RemoteCommandError: ".
function cleanIpcError(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');
}

function alertDialog(title, message, kicker = 'Please review') {
  return openDialog({
    kicker,
    title,
    submitLabel: 'OK',
    body: `<p class="dialog-text preline">${escapeHtml(cleanIpcError(message))}</p>`
  });
}

// ---------- non-blocking progress for long operations
//
// Operations run in the background and show up in a side "activity" panel, so
// you can keep working on other sites while a pull or push runs. Each operation
// has its own id; progress events carry that id so concurrent operations never
// mix. The main process still refuses two operations on the SAME site at once.
const activeOps = new Map();
let progressRouted = false;
let opCounter = 0;

function ensureProgressRouting() {
  if (progressRouted) return;
  progressRouted = true;
  bridge.onProgress((event) => {
    const op = activeOps.get(event.opId);
    if (!op) return;
    op.messageEl.textContent = event.bytes ? `${event.message} · ${formatBytes(event.bytes)}` : (event.message || '');
  });
}

function addActivity(opId, title) {
  ensureProgressRouting();
  const item = document.createElement('div');
  item.className = 'activity-item';
  item.innerHTML = `<span class="spinner" aria-hidden="true"></span><span class="activity-text"><strong>${escapeHtml(title)}</strong><small class="activity-msg">Starting…</small></span>`;
  ui.activity.appendChild(item);
  ui.activity.hidden = false;
  activeOps.set(opId, { item, messageEl: item.querySelector('.activity-msg') });
}

function removeActivity(opId) {
  const op = activeOps.get(opId);
  if (op) { op.item.remove(); activeOps.delete(opId); }
  if (!activeOps.size) ui.activity.hidden = true;
}

// `operation` receives the operation id so it can pass it to the IPC call; the
// progress events for that call then flow back to this operation's entry.
async function runOperation(title, operation) {
  const opId = `op-${Date.now()}-${++opCounter}`;
  addActivity(opId, title);
  try {
    return await operation(opId);
  } finally {
    removeActivity(opId);
  }
}

// ---------- rendering
function matchesSearch(...values) {
  const query = searchQuery.trim().toLowerCase();
  return !query || values.some((value) => String(value || '').toLowerCase().includes(query));
}

function visibleSites() {
  return (state.sites || []).filter((site) => matchesSearch(site.name, site.slug, site.remote?.path, site.remote?.url));
}

function render() {
  const sites = state.sites || [];
  const accounts = state.accounts || [];
  const running = sites.filter((site) => site.running).length;
  const linked = sites.filter((site) => site.remote).length;
  $('#nav-site-count').textContent = sites.length;
  $('#nav-account-count').textContent = accounts.length;
  $('#sites-summary').textContent = `${sites.length} site${sites.length === 1 ? '' : 's'} · ${running} running · ${linked} linked to cPanel`;
  const runtime = state.runtime;
  $('#runtime-label').textContent = runtime?.php?.valid
    ? `PHP ${runtime.php.version}${runtime.wpcli ? ' · WP-CLI' : ''}`
    : runtime?.error || 'Runtime needs setup';
  $('#status-runtime').classList.toggle('is-ok', Boolean(runtime?.php?.valid));
  $('#status-workspace').textContent = state.workspacePath || '';
  $('#status-workspace').title = state.workspacePath ? `Workspace: ${state.workspacePath}` : '';
  const ticker = `${sites.length} SITES ✦ ${running} RUNNING ✦ ${accounts.length} CPANEL ACCOUNTS ✦ MARIADB ${databaseStatus.running ? 'ONLINE' : 'IDLE'} ✦ BRAIN PRESS ${appInfo.version || ''} ✦ `;
  $('#ticker-a').textContent = ticker;
  $('#ticker-b').textContent = ticker;

  document.querySelectorAll('.nav-item[data-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.view === view));
  for (const name of Object.keys(VIEW_TITLES)) $(`#view-${name}`).hidden = view !== name;
  ui.search.placeholder = view === 'accounts' ? 'Search projects' : 'Search sites';
  ui.search.disabled = view === 'settings';
  renderTitle();
  renderSidebarSites();
  renderAccounts();
  renderSites();
  renderToolbar();
  if (view === 'settings') renderSettings();
  syncMenuContext();
}

function renderTitle() {
  $('#title-view').textContent = VIEW_TITLES[view];
  const site = view === 'sites' ? selectedSite() : null;
  $('#title-site').textContent = site ? site.name : '';
  document.title = site ? `${site.name} · Brain Press` : `${VIEW_TITLES[view]} · Brain Press`;
}

function renderSidebarSites() {
  $('#sidebar-sites').innerHTML = (state.sites || []).map((site) => `
    <button class="sidebar-site${site.id === selectedSiteId && view === 'sites' ? ' is-active' : ''}" data-sidebar-site="${escapeHtml(site.id)}" type="button" title="${escapeHtml(site.name)}">
      <span class="run-dot${site.running ? ' is-running' : ''}"></span><span class="sidebar-site-name">${escapeHtml(site.name)}</span>
    </button>`).join('');
}

function renderToolbar() {
  const site = selectedSite();
  const tools = $('#site-tools');
  tools.classList.toggle('is-disabled', !site);
  const toggle = $('[data-tool="toggle"]', tools);
  toggle.innerHTML = site?.running ? `${icon('stop')}<span>Stop</span>` : `${icon('play')}<span>Start</span>`;
  toggle.title = site?.running ? 'Stop site (Shift+F5)' : 'Start site (F5)';
  toggle.disabled = !site || siteBusy;
  $('[data-tool="open"]', tools).disabled = !site?.running;
  $('[data-tool="admin"]', tools).disabled = !site || siteBusy;
  $('[data-tool="push"]', tools).disabled = !canPush(site);
  $('#toolbar-site').textContent = site ? site.name : 'No site selected';
  renderDatabasePill();
}

function renderDatabasePill() {
  const pill = $('#db-pill');
  pill.classList.toggle('is-running', databaseStatus.running);
  $('#db-label').textContent = databaseStatus.running ? `MariaDB :${databaseStatus.port}` : 'MariaDB stopped';
  pill.title = databaseStatus.running ? `Local MariaDB is running on port ${databaseStatus.port}` : 'Local MariaDB is stopped. It starts with the first site; click to start it now.';
}

let lastMenuContext = '';
function syncMenuContext() {
  const site = selectedSite();
  const context = { view, site: site ? { id: site.id, running: Boolean(site.running), linked: Boolean(site.remote && accountForSite(site)), publishable: !site.remote && state.accounts.length > 0 } : null };
  const serialized = JSON.stringify(context);
  if (serialized === lastMenuContext) return;
  lastMenuContext = serialized;
  bridge.setMenuContext(context).catch(() => {});
}

function renderAccounts() {
  const accounts = state.accounts || [];
  ui.accountsEmpty.hidden = accounts.length > 0;
  ui.accounts.innerHTML = accounts.map((account) => {
    const discovery = discoveries.get(account.id);
    const isConnector = account.type === 'connector';
    const count = discovery?.data ? discovery.data.projects.filter((project) => project.wordpress).length : null;
    const port = isConnector ? account.ftpPort : account.port;
    const badge = isConnector ? 'Live' : (count === null ? (account.hostKeyFingerprint ? 'Verified' : 'New') : `${count} site${count === 1 ? '' : 's'}`);
    return `
    <button class="account-row${account.id === selectedAccountId ? ' is-selected' : ''}" data-account-id="${escapeHtml(account.id)}" type="button">
      <span class="tile account-tile">${icon('server')}</span>
      <span class="row-text"><strong>${escapeHtml(account.label)}</strong><small>${escapeHtml(account.username)}@${escapeHtml(account.host)}${port && port !== 22 && port !== 21 ? `:${escapeHtml(port)}` : ''}</small></span>
      <span class="badge">${badge}</span>
    </button>`;
  }).join('');
  renderProjects();
}

function renderProjects() {
  const account = selectedAccount();
  if (!account) {
    ui.projects.innerHTML = `<div class="detail-empty">${icon('server')}<h3>No account selected</h3><p>Add a cPanel account to see the WordPress projects inside public_html.</p></div>`;
    return;
  }
  const discovery = discoveries.get(account.id) || { status: 'idle' };
  if (account.type === 'connector') {
    ui.projects.innerHTML = `
      <div class="panel-title">
        <div><h2>${escapeHtml(account.label)}</h2><small class="selectable">${escapeHtml(account.username)}@${escapeHtml(account.host)} · live (no SSH)</small></div>
        <div class="panel-actions">
          <button class="button button-quiet button-small" data-account-action="edit" type="button">Edit</button>
          <button class="button button-ghost button-small danger-text" data-account-action="remove" type="button">Remove</button>
        </div>
      </div>
      <div class="panel-status"><p>This is a live (no-SSH) target. It is not browsed or pulled from. Open a local site, choose <strong>Push</strong>, and link this account as the site's live target to push to it.</p></div>`;
    return;
  }
  const head = `
    <div class="panel-title">
      <div><h2>${escapeHtml(account.label)}</h2><small class="selectable">${escapeHtml(account.username)}@${escapeHtml(account.host)} · scanning ${escapeHtml(account.webRoots.join(', '))}</small></div>
      <div class="panel-actions">
        <button class="button button-quiet button-small" data-account-action="rescan" type="button"${discovery.status === 'loading' ? ' disabled' : ''}>${icon('refresh')}Rescan</button>
        <button class="button button-quiet button-small" data-account-action="edit" type="button">Edit</button>
        <button class="button button-ghost button-small danger-text" data-account-action="remove" type="button">Remove</button>
      </div>
    </div>`;
  if (discovery.status === 'loading') {
    ui.projects.innerHTML = `${head}<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Connecting and scanning folders…</div>`;
    return;
  }
  if (discovery.status === 'error') {
    ui.projects.innerHTML = `${head}<div class="panel-status is-error"><p>${escapeHtml(discovery.error)}</p><button class="button button-quiet" data-account-action="rescan" type="button">Try again</button></div>`;
    return;
  }
  if (discovery.status !== 'ready') {
    ui.projects.innerHTML = `${head}<div class="panel-status"><p>Scan this account to list its WordPress projects.</p><button class="button button-primary" data-account-action="rescan" type="button">Scan now</button></div>`;
    return;
  }
  const all = discovery.data.projects;
  const projects = all
    .filter((project) => showFolders || project.wordpress)
    .filter((project) => matchesSearch(project.path, project.localSiteName))
    .sort((a, b) => Number(b.wordpress) - Number(a.wordpress) || a.path.localeCompare(b.path, undefined, { numeric: true }));
  const wordpressCount = all.filter((project) => project.wordpress).length;
  const missing = discovery.data.missingRoots.length
    ? `<p class="inline-warning">Not found on the server: ${escapeHtml(discovery.data.missingRoots.join(', '))}</p>` : '';
  ui.projects.innerHTML = `${head}
    <div class="panel-toolbar">
      <span class="toolbar-note">${wordpressCount} WordPress site${wordpressCount === 1 ? '' : 's'} · scanned ${escapeHtml(formatDate(discovery.data.scannedAt))}</span>
      <label class="checkbox-inline"><input id="show-folders" type="checkbox"${showFolders ? ' checked' : ''} /> Show other folders</label>
    </div>
    ${missing}
    <div class="table-head projects-table-head"><span>Project</span><span>WordPress</span><span>Local copy</span><span></span></div>
    <div class="projects-list">${projects.map((project) => `
      <div class="project-row${project.wordpress ? '' : ' is-folder'}">
        <span class="row-text"><strong>${escapeHtml(project.name)}${project.isRoot ? ' <em>(root)</em>' : ''}</strong><small class="selectable">${escapeHtml(project.path)}</small></span>
        <span>${project.wordpress ? `<span class="badge">${escapeHtml(project.version || 'Unknown')}</span>` : '<span class="muted">Not WordPress</span>'}</span>
        <span>${project.localSiteId ? `<button class="link-button" data-open-site="${escapeHtml(project.localSiteId)}" type="button">${escapeHtml(project.localSiteName)} ↗</button>` : '<span class="muted">—</span>'}</span>
        <span class="row-actions">${project.wordpress && project.configLocation !== 'none'
          ? `<button class="button button-small${project.localSiteId ? ' button-quiet' : ' button-primary'}" data-pull-path="${escapeHtml(project.path)}" type="button">${icon('download')}${project.localSiteId ? 'Pull again' : 'Pull'}</button>`
          : project.wordpress ? '<span class="muted" title="wp-config.php was not found">No wp-config</span>' : ''}</span>
      </div>`).join('') || `<div class="panel-status"><p>${searchQuery ? 'No projects match your search.' : 'No WordPress projects were found.'}</p></div>`}
    </div>`;
}

function renderSites() {
  const sites = visibleSites();
  ui.empty.hidden = (state.sites || []).length > 0;
  ui.sites.innerHTML = sites.map((site) => {
    const account = accountForSite(site);
    const lastSync = site.remote?.lastPushedAt || site.remote?.pulledAt || site.createdAt;
    return `
    <div class="site-row${site.id === selectedSiteId ? ' is-selected' : ''}" data-site-id="${escapeHtml(site.id)}" role="option" aria-selected="${site.id === selectedSiteId}">
      <span class="site-name-wrap"><span class="tile site-tile">${icon('wordpress')}</span><span class="row-text"><strong>${escapeHtml(site.name)}</strong><small>localhost:${escapeHtml(site.port)}</small></span></span>
      <span><span class="status-pill${site.running ? ' running' : ''}"><span class="run-dot${site.running ? ' is-running' : ''}"></span>${site.running ? 'Running' : 'Stopped'}</span></span>
      <span class="remote-state${site.remote ? ' linked' : ''}">${site.remote ? `${escapeHtml(account?.label || site.remote.host)} · ${escapeHtml(site.remote.path.split('/').pop())}` : 'Local only'}</span>
      <span class="last-opened">${escapeHtml(formatDate(lastSync))}</span>
    </div>`;
  }).join('') || ((state.sites || []).length ? '<div class="panel-status"><p>No sites match your search.</p></div>' : '');
  renderDetail();
}

// A linked site pushes to its server; a local-only site can be published to
// any configured account.
function canPush(site) {
  if (!site) return false;
  return site.remote ? Boolean(accountForSite(site)) : state.accounts.length > 0;
}

function renderRemoteSection(site) {
  if (!site.remote) {
    const hasAccounts = state.accounts.length > 0;
    return `<section class="detail-section"><div class="section-title"><strong>${icon('server')}cPanel</strong><span class="badge">Local only</span></div>
      <p class="detail-note">${hasAccounts
        ? 'This site was created on this computer. Publish it to a new or empty folder on a cPanel account; after that, Push updates it like a pulled site.'
        : 'This site was created on this computer. Add a cPanel account to publish it.'}</p>
      <div class="panel-actions"><button class="button button-primary button-small" data-action="push" type="button"${hasAccounts ? '' : ' disabled'}>${icon('upload')}Publish to cPanel…</button></div></section>`;
  }
  const account = accountForSite(site);
  const history = (site.remote.history || []).slice(0, 6).map((entry) => `
    <li><span class="history-type type-${escapeHtml(entry.type)}">${escapeHtml(entry.type)}</span>
      <span class="history-text">${escapeHtml(entry.message || '')}<small>${escapeHtml(formatDate(entry.at))}</small></span>
      ${entry.remoteBackup ? `<button class="link-button" data-restore="${escapeHtml(entry.remoteBackup)}" type="button" title="Put the server back to how it was before this ${escapeHtml(entry.type)}">Restore</button>` : ''}</li>`).join('');
  return `<section class="detail-section"><div class="section-title"><strong>${icon('server')}cPanel</strong><span class="badge${account ? ' badge-accent' : ' badge-warning'}">${account ? 'Linked' : 'Account missing'}</span></div>
    ${account ? '' : `<p class="inline-warning">Add the cPanel account ${escapeHtml(site.remote.username)}@${escapeHtml(site.remote.host)} again to push or refresh.</p>`}
    <dl class="facts">
      <dt>Account</dt><dd>${escapeHtml(account?.label || `${site.remote.username}@${site.remote.host}`)}</dd>
      <dt>Folder</dt><dd class="selectable">${escapeHtml(site.remote.path)}</dd>
      <dt>Live URL</dt><dd><button class="link-button" data-action="open-live" type="button">${escapeHtml(site.remote.url)} ↗</button></dd>
      ${site.remote.publishedAt ? `<dt>Published</dt><dd>${escapeHtml(formatDate(site.remote.publishedAt))}</dd>` : `<dt>Pulled</dt><dd>${escapeHtml(formatDate(site.remote.pulledAt))}</dd>`}
      <dt>Pushed</dt><dd>${escapeHtml(formatDate(site.remote.lastPushedAt))}</dd>
    </dl>
    <div class="panel-actions">
      <button class="button button-primary button-small" data-action="push" type="button"${account ? '' : ' disabled'}>${icon('upload')}Push to cPanel…</button>
      <button class="button button-quiet button-small" data-action="refresh" type="button"${account ? '' : ' disabled'}>${icon('download')}Update Copy from cPanel…</button>
    </div>
    ${history ? `<div class="subsection-label">${icon('history')}History</div><ol class="history-list">${history}</ol>` : ''}
  </section>`;
}

// Differences between this copy and its live server worth knowing before a push.
function versionNotes(site) {
  const notes = [];
  const live = site.remote;
  if (live?.wordpressVersion && site.wordpressVersion && live.wordpressVersion !== site.wordpressVersion) {
    notes.push(`The live site runs WordPress ${live.wordpressVersion}. Pushing with “WordPress core” ticked changes it to ${site.wordpressVersion}.`);
  }
  if (live?.phpVersion && site.phpVersion && live.phpVersion !== site.phpVersion) {
    notes.push(`The live server uses PHP ${live.phpVersion}; this copy runs PHP ${site.phpVersion}.`);
  }
  return notes.map((note) => `<p class="inline-warning">${escapeHtml(note)}</p>`).join('');
}

let pluginState = { siteId: null, status: 'idle', plugins: [], error: '' };

function renderPluginsSection(site) {
  const open = pluginState.siteId === site.id && pluginState.open;
  return `<details class="detail-section addon" id="plugins-details"${open ? ' open' : ''}><summary><strong>${icon('plug')}Plugins</strong><span class="badge" id="plugins-badge">${pluginState.siteId === site.id && pluginState.status === 'ready' ? `${pluginState.plugins.filter((plugin) => plugin.status.startsWith('active')).length} active` : 'Local'}</span></summary>
    <p class="detail-note">Switch plugins on and off in this local copy. This works even when a plugin breaks the site. The live site changes only when you push the database.</p>
    <div id="plugins-body">${renderPluginList(site)}</div>
  </details>`;
}

function renderPluginList(site) {
  if (pluginState.siteId !== site.id || pluginState.status === 'idle' || pluginState.status === 'loading') {
    return '<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Reading plugins with WP-CLI…</div>';
  }
  if (pluginState.status === 'error') {
    return `<p class="inline-warning">${escapeHtml(pluginState.error)}</p><button class="button button-quiet button-small" data-action="plugins-reload" type="button">${icon('refresh')}Try again</button>`;
  }
  const rows = pluginState.plugins.map((plugin) => `
    <div class="plugin-row${plugin.status.startsWith('active') ? ' is-active' : ''}">
      <span class="row-text"><strong title="${escapeHtml(plugin.title)}">${escapeHtml(plugin.title)}</strong><small>${escapeHtml(plugin.name)}${plugin.version ? ` · ${escapeHtml(plugin.version)}` : ''}${plugin.update ? ' · update available' : ''}</small></span>
      ${plugin.canToggle
        ? `<label class="switch" title="${plugin.status.startsWith('active') ? 'Deactivate' : 'Activate'} ${escapeHtml(plugin.title)}"><input type="checkbox" data-plugin="${escapeHtml(plugin.name)}"${plugin.status.startsWith('active') ? ' checked' : ''}${pluginState.busy ? ' disabled' : ''} /><span class="switch-track"><span class="switch-thumb"></span></span></label>`
        : `<span class="badge">${escapeHtml(plugin.status)}</span>`}
    </div>`).join('');
  return `${rows || '<p class="detail-note">No plugins are installed.</p>'}
    <div class="panel-actions plugin-actions">
      <button class="button button-ghost button-small" data-action="plugins-reload" type="button"${pluginState.busy ? ' disabled' : ''}>${icon('refresh')}Reload</button>
      <button class="button button-ghost button-small danger-text" data-action="plugins-off" type="button"${pluginState.busy || !pluginState.plugins.some((plugin) => plugin.status === 'active') ? ' disabled' : ''}>Deactivate all</button>
    </div>`;
}

async function loadPlugins(site, operation = () => bridge.listPlugins(site.id)) {
  pluginState = { ...pluginState, siteId: site.id, open: true, busy: true, status: pluginState.siteId === site.id && pluginState.status === 'ready' ? 'ready' : 'loading' };
  refreshPluginsUi(site);
  try {
    pluginState = { siteId: site.id, open: true, busy: false, status: 'ready', plugins: await operation(), error: '' };
  } catch (error) {
    pluginState = { siteId: site.id, open: true, busy: false, status: 'error', plugins: [], error: error.message };
  }
  refreshPluginsUi(site);
}

function refreshPluginsUi(site) {
  if (selectedSiteId !== site.id) return;
  const body = $('#plugins-body');
  if (body) body.innerHTML = renderPluginList(site);
  const badge = $('#plugins-badge');
  if (badge && pluginState.status === 'ready') badge.textContent = `${pluginState.plugins.filter((plugin) => plugin.status.startsWith('active')).length} active`;
}

function renderGitSection(site) {
  if (!site.gitRepository) {
    return `<details class="detail-section addon"><summary><strong>${icon('branch')}Git</strong><span class="badge">Add-on · off</span></summary>
      <p class="detail-note">Optional version control for this site's files. Pushing to cPanel does not need Git.</p>
      <button class="button button-quiet button-small" data-action="git-enable" type="button">Enable Git for this site</button></details>`;
  }
  return `<details class="detail-section addon" id="git-details"><summary><strong>${icon('branch')}Git</strong><span class="badge">${site.gitConnected ? 'Remote connected' : 'Local'}</span></summary>
    <form class="inline-form" id="git-form"><input name="remote" type="text" inputmode="url" placeholder="HTTPS, ssh://, or git@host:path" aria-label="Git remote URL" /><button class="button button-quiet button-small" type="submit">Connect</button></form>
    <div class="git-activity" id="git-activity" role="status" aria-live="polite"${gitBusyMessage ? '' : ' hidden'}><span class="git-activity-track" role="progressbar" aria-label="Git operation in progress"><span></span></span><span class="git-activity-label">${escapeHtml(gitBusyMessage)}</span></div>
    <div class="branch-bar" id="git-branches"></div>
    <pre class="git-output selectable" id="git-output">Open to load Git status.</pre>
    <div class="panel-actions"><button class="button button-ghost button-small" data-git-action data-action="git-status" type="button">${icon('refresh')}Status</button><button class="button button-ghost button-small" data-git-action data-action="git-pull" type="button">${icon('download')}Pull</button><button class="button button-ghost button-small" data-git-action data-action="git-push" type="button">${icon('upload')}Push</button></div>
    <form class="inline-form" id="commit-form"><input name="message" maxlength="120" placeholder="Describe your changes" aria-label="Commit message" /><button class="button button-quiet button-small" type="submit">Commit</button></form>
  </details>`;
}

function renderDetail() {
  const site = selectedSite();
  if (!site) {
    ui.detail.innerHTML = `<div class="detail-empty">${icon('layers')}<h3>No site selected</h3><p>Select a site to run it, push it to cPanel, or refresh it from the server.</p></div>`;
    return;
  }
  const gitWasOpen = $('#git-details')?.open;
  const scrollTop = ui.detail.scrollTop;
  ui.detail.innerHTML = `
    <div class="detail-head">
      <div class="detail-title"><span class="tile site-tile">${icon('wordpress')}</span><div><h2>${escapeHtml(site.name)}</h2><small><span class="run-dot${site.running ? ' is-running' : ''}"></span>${site.running ? 'Running' : 'Stopped'}</small></div></div>
      <div class="icon-actions">
        <button class="icon-button" data-action="${site.running ? 'stop' : 'start'}" type="button" title="${site.running ? 'Stop site (Shift+F5)' : 'Start site (F5)'}" aria-label="${site.running ? 'Stop site' : 'Start site'}">${icon(site.running ? 'stop' : 'play')}</button>
        <button class="icon-button" data-action="restart" type="button" title="Restart site" aria-label="Restart site"${site.running ? '' : ' disabled'}>${icon('refresh')}</button>
        <button class="icon-button" data-action="folder" type="button" title="Open site folder (Ctrl+E)" aria-label="Open site folder">${icon('folder')}</button>
        <button class="icon-button" data-action="more" type="button" title="More actions" aria-label="More actions">${icon('more')}</button>
      </div>
    </div>
    <div class="url-bar"><span class="url-label">Local</span><span class="url-value selectable">${escapeHtml(siteUrl(site).replace(/^https?:\/\//, ''))}</span><button class="button button-quiet button-small" data-action="admin" type="button" title="Open WordPress admin already logged in (Ctrl+Shift+L)">${icon('key')}WP Admin</button><button class="button button-quiet button-small" data-action="open-url" type="button"${site.running ? '' : ' disabled'}>${icon('external')}Open</button></div>
    <div class="stat-grid">
      <button class="stat stat-button" data-action="wordpress" type="button" title="Change the WordPress version"><span class="stat-label">WordPress</span><strong>${escapeHtml(site.wordpressVersion || 'Unknown')}</strong><span class="stat-change">Change…</span></button>
      <button class="stat stat-button" data-action="php" type="button" title="Change the PHP version"><span class="stat-label">PHP</span><strong>${escapeHtml(site.phpVersion || 'Bundled')}</strong><span class="stat-change">Change…</span></button>
      <div class="stat"><span class="stat-label">Port</span><strong>${escapeHtml(site.port)}</strong></div>
    </div>
    ${versionNotes(site)}
    ${renderRemoteSection(site)}
    <section class="detail-section"><div class="section-title"><strong>${icon('database')}Local database</strong><span class="badge selectable">${escapeHtml(site.database?.name || '')}</span></div>
      <div class="panel-actions"><button class="button button-ghost button-small" data-action="db-export" type="button">${icon('download')}Export…</button><button class="button button-ghost button-small" data-action="db-import" type="button">${icon('upload')}Import…</button><button class="button button-ghost button-small" data-action="backups" type="button">${icon('history')}Local backups</button></div></section>
    ${renderPluginsSection(site)}
    ${renderGitSection(site)}
    <section class="detail-section danger-zone"><button class="button button-ghost button-small danger-text" data-action="delete" type="button">${icon('trash')}Delete this local site…</button></section>`;
  ui.detail.scrollTop = scrollTop;
  const details = $('#git-details');
  if (details) {
    if (gitWasOpen) {
      details.open = true;
      loadGitStatus(site.id);
    }
    details.addEventListener('toggle', () => { if (details.open) loadGitStatus(site.id); });
  }
  const plugins = $('#plugins-details');
  plugins?.addEventListener('toggle', () => {
    if (!plugins.open) {
      if (pluginState.siteId === site.id) pluginState.open = false;
      return;
    }
    if (pluginState.siteId !== site.id || pluginState.status !== 'ready') loadPlugins(site);
    else pluginState.open = true;
  });
  updateGitActivity();
  updateSiteActivity();
}

function renderSettings() {
  const current = document.documentElement.dataset.theme;
  $('#theme-grid').innerHTML = (appInfo.themes || []).map((theme) => `
    <button class="theme-card${theme.id === current ? ' is-active' : ''}" data-theme-choice="${escapeHtml(theme.id)}" type="button" role="radio" aria-checked="${theme.id === current}">
      <span class="theme-preview preview-${escapeHtml(theme.id)}"><span></span><span></span><span></span></span>
      <span class="theme-name">${escapeHtml(theme.label)}${theme.id === current ? icon('check') : ''}</span>
      <small>${escapeHtml(theme.description)}</small>
    </button>`).join('');
  $('#settings-workspace').textContent = state.workspacePath || '—';
  $('#settings-data').textContent = state.runtime?.dataRoot || '—';
  $('#settings-about').innerHTML = `
    <dt>Version</dt><dd>Brain Press ${escapeHtml(appInfo.version)}</dd>
    <dt>PHP</dt><dd>${escapeHtml(state.runtime?.php?.version || '—')}</dd>
    <dt>MariaDB</dt><dd>${databaseStatus.running ? `Running on port ${escapeHtml(databaseStatus.port)}` : 'Stopped'}</dd>
    <dt>Made by</dt><dd>Muhammad Wasif</dd>`;
  renderControlStatus();
  renderUpdateStatus();
}

// ---------- updates
let updateState = { status: 'idle' };

const UPDATE_LABELS = {
  idle: 'Checking for updates shortly…',
  checking: 'Checking for updates…',
  downloading: 'Downloading the update…',
  ready: 'An update is ready. It installs when you quit Brain Press.',
  current: 'Brain Press is up to date.',
  error: 'Could not check for updates.',
  unsupported: 'Updates apply to an installed copy only.'
};

function renderUpdateStatus() {
  const facts = $('#settings-update');
  const actions = $('#settings-update-actions');
  if (!facts || !actions) return;
  const state = updateState || {};
  const message = state.status === 'downloading' && state.percent
    ? `Downloading the update… ${state.percent}%`
    : (UPDATE_LABELS[state.status] || UPDATE_LABELS.idle);

  facts.innerHTML = `
    <dt>Status</dt><dd>${escapeHtml(message)}</dd>
    ${state.version ? `<dt>New version</dt><dd>${escapeHtml(state.version)}</dd>` : ''}
    ${state.checkedAt ? `<dt>Last checked</dt><dd>${escapeHtml(formatDate(new Date(state.checkedAt).toISOString()))}</dd>` : ''}
    ${state.error ? `<dt>Note</dt><dd>${escapeHtml(state.error)}</dd>` : ''}`;

  actions.innerHTML = state.status === 'ready'
    ? '<button class="button button-primary button-small" id="update-install" type="button">Restart and update now</button>'
    : `<button class="button button-quiet button-small" id="update-check" type="button"${state.status === 'checking' || state.status === 'downloading' ? ' disabled' : ''}>Check for updates</button>`;
}

async function applyUpdateState(next) {
  const wasReady = updateState?.status === 'ready';
  updateState = next || updateState;
  renderUpdateStatus();
  if (!wasReady && updateState.status === 'ready') {
    notify(`Brain Press ${updateState.version || ''} is ready. It installs when you quit, or restart now from Settings.`.replace('  ', ' '));
  }
}

const CONTROL_LABELS = {
  approved: 'Approved — this computer may use cPanel.',
  pending: 'Waiting for approval. cPanel actions are blocked until your company approves this computer.',
  blocked: 'Blocked by your company. cPanel actions are turned off.',
  unknown: 'Not yet confirmed with your company. Check your internet connection.'
};

function renderControlStatus() {
  const panel = $('#settings-control-panel');
  if (!panel) return;
  const control = state.control || {};
  if (!control.enabled) { panel.hidden = true; return; }
  panel.hidden = false;
  $('#settings-control').innerHTML = `
    <dt>Status</dt><dd>${escapeHtml(CONTROL_LABELS[control.approval] || CONTROL_LABELS.unknown)}</dd>
    <dt>Dashboard</dt><dd class="selectable">${escapeHtml(control.url || '—')}${control.usingFallback ? ' <small class="field-hint">(spare address — the main one could not be reached)</small>' : ''}</dd>
    <dt>This computer</dt><dd class="selectable">${escapeHtml(control.deviceId || 'registering…')}</dd>
    <dt>Last confirmed</dt><dd>${control.approvalCheckedAt ? escapeHtml(formatDate(new Date(control.approvalCheckedAt).toISOString())) : '—'}</dd>
    ${control.error ? `<dt>Note</dt><dd>${escapeHtml(control.error)}</dd>` : ''}`;
}

function updateSiteActivity() {
  ui.detail.querySelectorAll('[data-action="start"], [data-action="stop"], [data-action="restart"]')
    .forEach((control) => { control.disabled = siteBusy || (control.dataset.action === 'restart' && !selectedSite()?.running); });
  const toggle = $('[data-tool="toggle"]');
  if (toggle) toggle.disabled = siteBusy || !selectedSite();
}

function updateGitActivity() {
  const activity = $('#git-activity');
  if (!activity) return;
  activity.hidden = !gitBusyMessage;
  activity.querySelector('.git-activity-label').textContent = gitBusyMessage;
  ui.detail.querySelectorAll('[data-git-action], #git-form input, #git-form button, #commit-form input, #commit-form button')
    .forEach((control) => { control.disabled = Boolean(gitBusyMessage); });
}

// ---------- state
async function refreshState() {
  applyState(await bridge.getState());
  render();
}

function setView(next) {
  if (!VIEW_TITLES[next]) return;
  if (next !== view) {
    searchQuery = '';
    ui.search.value = '';
  }
  view = next;
  render();
  $('#content').scrollTop = 0;
  if (view === 'accounts') {
    const account = selectedAccount();
    if (account && !discoveries.has(account.id)) loadProjects(account.id);
  }
}

async function applyTheme(themeId) {
  document.documentElement.dataset.theme = themeId;
  if (view === 'settings') renderSettings();
}

async function pollRuntime() {
  try {
    const status = await bridge.runtimeStatus();
    const next = status.database || { running: false };
    if (next.running !== databaseStatus.running || next.port !== databaseStatus.port) {
      databaseStatus = next;
      renderDatabasePill();
    }
  } catch {
    // The next poll tries again.
  }
}

// ---------- accounts
function accountForm(account) {
  const type = account?.type === 'connector' ? 'connector' : 'ssh';
  const isKey = account?.authType === 'key';
  const connector = type === 'connector';
  return `
    <div class="field-grid">
      <label class="field wide"><span>Connection type</span><select name="type">
        <option value="ssh"${connector ? '' : ' selected'}>Dev server — SSH (pull &amp; push)</option>
        <option value="connector"${connector ? ' selected' : ''}>Live site — no SSH (FTPS + connector)</option>
      </select></label>
    </div>
    <p class="dialog-text type-note ssh-note"${connector ? ' hidden' : ''}>Signs in over SSH with your cPanel username. Your password or key passphrase is encrypted with Windows credential protection on this computer.</p>
    <p class="dialog-text type-note connector-note"${connector ? '' : ' hidden'}>Files move over SFTP (SSH), FTPS, or FTP; a small connector runs the database and file work on the live site and is removed after each sync. Link this account to a site from that site's Push dialog.</p>
    <div class="field-grid">
      <label class="field wide"><span>Name</span><input name="label" maxlength="60" placeholder="Main hosting" value="${escapeHtml(account?.label || '')}" /></label>
      <label class="field"><span class="host-label">${connector ? 'FTP host' : 'Server name'}</span><input name="host" required placeholder="server123.yourhost.com" value="${escapeHtml(account?.host || '')}" /></label>
      <label class="field ssh-only"${connector ? ' hidden' : ''}><span>SSH port</span><input name="port" type="number" min="1" max="65535" value="${escapeHtml(account?.port || 22)}" /></label>
      <label class="field connector-only"${connector ? '' : ' hidden'}><span>Transfer method</span><select name="transfer">
        <option value="ftps"${(account?.transfer || 'ftps') === 'ftps' ? ' selected' : ''}>FTPS (FTP over TLS)</option>
        <option value="ftp"${account?.transfer === 'ftp' ? ' selected' : ''}>FTP (plain)</option>
        <option value="sftp"${account?.transfer === 'sftp' ? ' selected' : ''}>SFTP (over SSH)</option>
      </select></label>
      <label class="field connector-only"${connector ? '' : ' hidden'}><span class="port-label">Port</span><input name="ftpPort" type="number" min="1" max="65535" value="${escapeHtml(account?.ftpPort || 21)}" /></label>
      <label class="field"><span class="user-label">${connector ? 'FTP username' : 'cPanel username'}</span><input name="username" required placeholder="account" value="${escapeHtml(account?.username || '')}" /></label>
      <label class="field ssh-only"${connector ? ' hidden' : ''}><span>Sign in with</span><select name="authType"><option value="password"${isKey ? '' : ' selected'}>Password</option><option value="key"${isKey ? ' selected' : ''}>SSH key</option></select></label>
      <label class="field wide key-only"${!connector && isKey ? '' : ' hidden'}><span>Private key file</span><span class="input-with-button"><input name="privateKeyPath" placeholder="C:\\Users\\you\\.ssh\\id_ed25519" value="${escapeHtml(account?.privateKeyPath || '')}" /><button class="button button-quiet button-small" type="button" data-choose-key>Browse…</button></span></label>
      <label class="field wide"><span class="secret-label">${connector ? 'FTP password' : (isKey ? 'Key passphrase (if any)' : 'cPanel password')}</span><input name="secret" type="password" autocomplete="off" placeholder="${account ? 'Leave blank to keep the saved one' : ''}" /></label>
      <label class="field wide"><span>Folders to scan</span><input name="webRoots" value="${escapeHtml((account?.webRoots || ['public_html']).join(', '))}" /><small class="field-hint">Separate with commas. Add addon-domain folders such as example2.com if they live outside public_html.</small></label>
    </div>`;
}

function wireAccountForm(body) {
  const typeSel = $('select[name="type"]', body);
  const authType = $('select[name="authType"]', body);
  const transfer = $('select[name="transfer"]', body);
  const portInput = $('input[name="ftpPort"]', body);
  let lastTransferDefault = String(portInput?.value || '');
  const sync = () => {
    const connector = typeSel.value === 'connector';
    const isSftp = connector && transfer && transfer.value === 'sftp';
    body.querySelectorAll('.ssh-only').forEach((el) => { el.hidden = connector; });
    body.querySelectorAll('.connector-only').forEach((el) => { el.hidden = !connector; });
    $('.ssh-note', body).hidden = connector;
    $('.connector-note', body).hidden = !connector;
    $('.host-label', body).textContent = connector ? (isSftp ? 'SSH host' : 'FTP host') : 'Server name';
    $('.user-label', body).textContent = connector ? (isSftp ? 'SSH username' : 'FTP username') : 'cPanel username';
    const portLabel = $('.port-label', body);
    if (portLabel) portLabel.textContent = isSftp ? 'SSH port' : 'FTP port';
    const isKey = authType.value === 'key';
    $('.key-only', body).hidden = connector || !isKey;
    $('.secret-label', body).textContent = connector ? (isSftp ? 'SSH password' : 'FTP password') : (isKey ? 'Key passphrase (if any)' : 'cPanel password');
  };
  typeSel.addEventListener('change', sync);
  authType.addEventListener('change', sync);
  if (transfer) {
    transfer.addEventListener('change', () => {
      const defaults = { ftps: '21', ftp: '21', sftp: '22' };
      if (portInput && (portInput.value === '' || portInput.value === lastTransferDefault)) {
        portInput.value = defaults[transfer.value] || '21';
        lastTransferDefault = portInput.value;
      }
      sync();
    });
  }
  $('[data-choose-key]', body).addEventListener('click', async () => {
    const file = await bridge.chooseKeyFile();
    if (file) $('input[name="privateKeyPath"]', body).value = file;
  });
  sync();
}

async function openAccountDialog(account) {
  const saved = await openDialog({
    kicker: account ? 'Edit cPanel account' : 'New cPanel account',
    title: account ? `Edit ${account.label}` : 'Connect a cPanel account.',
    body: accountForm(account),
    submitLabel: account ? 'Save changes' : 'Save and connect',
    onOpen: wireAccountForm,
    onSubmit: async (form) => {
      const payload = Object.fromEntries(new FormData(form).entries());
      if (account) payload.id = account.id;
      return bridge.saveAccount(payload);
    }
  });
  if (!saved) return;
  applyState(saved);
  selectedAccountId = saved.savedAccountId;
  discoveries.delete(saved.savedAccountId);
  setView('accounts');
  loadProjects(saved.savedAccountId);
}

async function confirmTrust(account, fingerprint) {
  return openDialog({
    kicker: 'Verify the server',
    title: 'Is this your server?',
    submitLabel: 'Trust this server',
    body: `<p class="dialog-text">This is the first time Brain Press connects to <strong>${escapeHtml(account.host)}</strong>. Check that the fingerprint below matches the one your host shows (in WHM, in your host's documentation, or from support). Brain Press will refuse to connect if it ever changes.</p>
      <code class="fingerprint">${escapeHtml(fingerprint)}</code>`
  });
}

async function loadProjects(accountId) {
  const account = state.accounts.find((entry) => entry.id === accountId);
  if (!account) return;
  // A connector (live, no-SSH) account is not browsed or pulled from; it is a
  // push target you link to a site from that site's Push dialog.
  if (account.type === 'connector') {
    discoveries.set(accountId, { status: 'connector' });
    renderAccounts();
    return;
  }
  discoveries.set(accountId, { status: 'loading' });
  renderAccounts();
  try {
    let test = await bridge.testAccount(accountId);
    if (test.needsTrust) {
      if (!await confirmTrust(account, test.fingerprint)) throw new Error('Brain Press will not connect until you confirm the server fingerprint.');
      test = await bridge.trustAccount(accountId, test.fingerprint);
      await refreshState();
    }
    const data = await bridge.discoverProjects(accountId);
    discoveries.set(accountId, { status: 'ready', data });
  } catch (error) {
    discoveries.set(accountId, { status: 'error', error: error.message });
  }
  renderAccounts();
}

async function removeAccount(account) {
  const linked = state.sites.filter((site) => site.remote && accountForSite(site)?.id === account.id).length;
  const confirmed = await openDialog({
    kicker: 'Remove account',
    title: `Remove ${account.label}?`,
    danger: true,
    submitLabel: 'Remove account',
    body: `<p class="dialog-text">Brain Press forgets this account and its saved password. Nothing on the server changes.${linked ? ` ${linked} local site(s) stay on this computer and can be linked again by adding the account back.` : ''}</p>`
  });
  if (!confirmed) return;
  applyState(await bridge.deleteAccount(account.id));
  discoveries.delete(account.id);
  render();
  notify('Account removed.');
}

// ---------- pull
async function openPullDialog(accountId, remotePath) {
  const account = state.accounts.find((entry) => entry.id === accountId);
  let inspection;
  const request = await openDialog({
    kicker: 'Pull from cPanel',
    title: `Pull ${remotePath.split('/').pop()}`,
    submitLabel: 'Start pull',
    body: '<div class="projects-status"><span class="spinner" aria-hidden="true"></span>Reading the site on the server…</div>',
    onOpen: async () => {
      const submit = $('#action-submit');
      submit.disabled = true;
      try {
        inspection = await bridge.inspectProject(accountId, remotePath);
        const existing = state.sites.some((site) => site.remote?.path === remotePath && site.remote?.host === account.host);
        setDialogBody(`
          <dl class="remote-facts wide">
            <dt>Live URL</dt><dd>${escapeHtml(inspection.url)}</dd>
            <dt>Folder</dt><dd>${escapeHtml(inspection.path)}</dd>
            <dt>Database</dt><dd>${escapeHtml(inspection.database)} · tables ${escapeHtml(inspection.tablePrefix)}* · ${escapeHtml(formatBytes(inspection.databaseBytes))}</dd>
            <dt>Files</dt><dd>${escapeHtml(formatBytes((inspection.totalKb || 0) * 1024))} (uploads ${escapeHtml(formatBytes((inspection.uploadsKb || 0) * 1024))})</dd>
            <dt>Server</dt><dd>${escapeHtml(inspection.serverVersion || 'Unknown')}</dd>
            <dt>PHP</dt><dd>${escapeHtml(describeServerPhp(inspection.php))}</dd>
          </dl>
          ${inspection.warnings.map((warning) => `<p class="inline-warning">${escapeHtml(warning)}</p>`).join('')}
          ${existing ? '<p class="inline-warning">You already have a local copy of this project. Pulling again creates a second copy; use "Update Copy from cPanel" on the existing site to update it instead.</p>' : ''}
          <div class="field-grid">
            <label class="field wide"><span>Local site name</span><input name="name" maxlength="60" required value="${escapeHtml(inspection.name + (existing ? ' copy' : ''))}" /></label>
          </div>
          <label class="checkbox-row"><input name="includeUploads" type="checkbox" checked /><span><strong>Include uploads</strong><small>Media library files. Leave off for very large sites; images will then load from nowhere locally.</small></span></label>
          <p class="dialog-text small">Nothing on the server is changed by a pull.</p>`);
        submit.disabled = false;
        $('#action-body input[name="name"]')?.focus();
      } catch (error) {
        setDialogBody('');
        showDialogError(error.message);
      }
    },
    onSubmit: (form) => {
      const data = new FormData(form);
      const name = String(data.get('name') || '').trim();
      if (!name) throw new Error('Give the local site a name.');
      return { accountId, path: remotePath, name, includeUploads: data.get('includeUploads') === 'on' };
    }
  });
  if (!request || !inspection) return;
  try {
    const result = await runOperation(`Pulling ${remotePath.split('/').pop()}`, (opId) => bridge.pullProject({ ...request, opId }));
    applyState(result);
    const discovery = discoveries.get(accountId);
    if (discovery?.status === 'ready') {
      discovery.data.projects = discovery.data.projects.map((project) => project.path === remotePath
        ? { ...project, localSiteId: result.selectedSiteId, localSiteName: request.name } : project);
    }
    setView('sites');
    notify('Pulled. Start the site to open it in your browser.');
    if (result.warnings?.length) alertDialog('Pulled with notes', result.warnings.join('\n'), 'Pull complete');
  } catch (error) {
    alertDialog('The pull did not finish', error.message, 'Pull failed');
  }
}

// ---------- push, refresh, restore
// Links a site to a live (no-SSH, connector) target.
async function openLiveTargetDialog(site) {
  const accounts = state.accounts || [];
  if (!accounts.length) {
    alertDialog('Add an account first', 'Add a cPanel account (SSH, or a "Live site — no SSH" one) under cPanel accounts, then link it here.', 'Live target');
    return null;
  }
  const current = site.liveTarget;
  return openDialog({
    kicker: 'Live target',
    title: `Live target for ${site.name}`,
    submitLabel: 'Save live target',
    body: `
      <p class="dialog-text">The live copy of this site: which account (an SSH server or a no-SSH live one), its folder on that server, and the live URL.</p>
      <div class="field-grid">
        <label class="field wide"><span>Live account</span><select name="accountId">${accounts.map((account) => `<option value="${escapeHtml(account.id)}"${current?.accountId === account.id ? ' selected' : ''}>${escapeHtml(account.label)} · ${account.type === 'connector' ? 'no-SSH' : 'SSH'}</option>`).join('')}</select></label>
        <label class="field wide"><span>Folder on the live server</span><input name="remotePath" required placeholder="public_html/clientsite" value="${escapeHtml(current?.path || '')}" /></label>
        <label class="field wide"><span>Live site URL</span><input name="liveUrl" required placeholder="https://clientsite.com" value="${escapeHtml(current?.url || '')}" /></label>
      </div>`,
    onSubmit: async (form) => bridge.setLiveTarget(site.id, Object.fromEntries(new FormData(form).entries()))
  });
}

const PUSH_SCOPE_DEFAULTS = { database: true, themes: true, plugins: true, uploads: false, core: false };

function pushScopeList(site) {
  return `<fieldset class="scope-list"><legend>What to push</legend>
    ${Object.entries(PUSH_SCOPE_LABELS).map(([scope, [label, hint]]) => `<label class="checkbox-row"><input name="scope-${scope}" type="checkbox"${PUSH_SCOPE_DEFAULTS[scope] ? ' checked' : ''} /><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(hint)}</small></span></label>`).join('')}
  </fieldset>`;
}

async function openPushDialog(site) {
  let preview;
  let devReady = false;
  const canLive = Boolean(site.liveTarget) || (state.accounts || []).length > 0;

  const targetToggle = () => canLive ? `
    <div class="field-grid"><label class="field wide"><span>Push to</span><select name="target" id="push-target">
      <option value="dev">Dev server — SSH (${escapeHtml(site.remote?.host || 'origin')})</option>
      <option value="live">Live site — no SSH${site.liveTarget ? ` (${escapeHtml(site.liveTarget.host)})` : ''}</option>
    </select></label></div>` : '';

  const renderDev = () => {
    if (!devReady) {
      setDialogBody(`${targetToggle()}<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Checking the live site for changes since your last sync…</div>`);
      wireTarget();
      $('#action-submit').disabled = true;
      return;
    }
    const drift = preview.drift.length
      ? `<div class="drift-box"><strong>The live site changed since you pulled it</strong><ul>${preview.drift.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
         <label class="checkbox-row"><input name="acknowledgeDrift" type="checkbox" /><span><strong>Overwrite those live changes</strong><small>Needed only when pushing the database.</small></span></label></div>`
      : '<p class="ok-note">No changes on the live site since your last sync.</p>';
    setDialogBody(`${targetToggle()}
      <p class="dialog-text">From <strong>${escapeHtml(preview.localUrl)}</strong> to <strong>${escapeHtml(preview.remoteUrl)}</strong> (${escapeHtml(preview.accountLabel)} · ${escapeHtml(preview.remotePath)}). The server is backed up first, and URLs are rewritten for the live site.</p>
      ${preview.prefixMismatch ? '<p class="inline-warning">The server now uses a different table prefix. Pushing is blocked; pull the site again.</p>' : ''}
      ${drift}
      ${preview.warnings.map((warning) => `<p class="inline-warning">${escapeHtml(warning)}</p>`).join('')}
      ${pushScopeList(site)}
      <div class="field-grid"><label class="field wide"><span>Type <code class="confirm-term">${escapeHtml(preview.confirmationText)}</code> to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>
      <p class="dialog-text small">Files you deleted locally are not deleted on the server. wp-config.php and .htaccess on the server are never changed.</p>`);
    wireTarget();
    $('#action-submit').disabled = Boolean(preview.prefixMismatch);
    $('#action-body input[name="confirmation"]')?.focus();
  };

  const renderLive = () => {
    if (!site.liveTarget) {
      setDialogBody(`${targetToggle()}
        <div class="panel-status"><p>This site has no live target yet. Link one, then push to it (over SSH, or no-SSH over FTPS/SFTP).</p>
        <button class="button button-primary" type="button" data-link-live>Set up a live target…</button></div>`);
      wireTarget();
      $('[data-link-live]', $('#action-body'))?.addEventListener('click', async () => {
        const saved = await openLiveTargetDialog(site);
        if (saved) { applyState(saved); site = state.sites.find((entry) => entry.id === site.id) || site; renderLive(); }
      });
      $('#action-submit').disabled = true;
      return;
    }
    const confirmWord = site.liveTarget.path.split('/').pop();
    setDialogBody(`${targetToggle()}
      <p class="dialog-text">From <strong>${escapeHtml(siteUrl(site))}</strong> to the live site <strong>${escapeHtml(site.liveTarget.url)}</strong> (${escapeHtml(site.liveTarget.username)}@${escapeHtml(site.liveTarget.host)} · ${escapeHtml(site.liveTarget.path)}). The live site is backed up first.</p>
      <div class="drift-box"><strong>Live push</strong><ul><li>Brain Press cannot preview the live database from here.</li></ul>
        <label class="checkbox-row"><input name="acknowledgeDrift" type="checkbox" /><span><strong>Overwrite live database changes</strong><small>Needed only when pushing the database. Leave the database unticked to push files only.</small></span></label></div>
      ${pushScopeList(site)}
      <div class="field-grid"><label class="field wide"><span>Type <code class="confirm-term">${escapeHtml(confirmWord)}</code> to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>
      <p class="panel-actions"><button class="button button-quiet button-small" type="button" data-link-live>Change live target…</button></p>`);
    wireTarget();
    $('[data-link-live]', $('#action-body'))?.addEventListener('click', async () => {
      const saved = await openLiveTargetDialog(site);
      if (saved) { applyState(saved); site = state.sites.find((entry) => entry.id === site.id) || site; renderLive(); }
    });
    $('#action-submit').disabled = false;
    $('#action-body input[name="confirmation"]')?.focus();
  };

  function wireTarget() {
    const select = $('#push-target');
    if (select) select.addEventListener('change', () => (select.value === 'live' ? renderLive() : renderDev()));
  }

  const options = await openDialog({
    kicker: 'Push to cPanel',
    title: `Push ${site.name}`,
    submitLabel: 'Back up server and push',
    danger: true,
    body: '<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Loading…</div>',
    onOpen: async () => {
      renderDev();
      try {
        preview = await bridge.pushPreview(site.id);
        devReady = true;
        if (($('#push-target')?.value || 'dev') === 'dev') renderDev();
      } catch (error) {
        devReady = true;
        preview = { drift: [], warnings: [error.message], localUrl: siteUrl(site), remoteUrl: site.remote?.url || '', accountLabel: '', remotePath: site.remote?.path || '', confirmationText: (site.remote?.path || '').split('/').pop(), prefixMismatch: true };
        if (($('#push-target')?.value || 'dev') === 'dev') renderDev();
      }
    },
    onSubmit: (form) => {
      const data = new FormData(form);
      const target = data.get('target') === 'live' ? 'live' : 'dev';
      const scopes = Object.fromEntries(Object.keys(PUSH_SCOPE_LABELS).map((scope) => [scope, data.get(`scope-${scope}`) === 'on']));
      if (!Object.values(scopes).some(Boolean)) throw new Error('Choose at least one part of the site to push.');
      const acknowledgeDrift = data.get('acknowledgeDrift') === 'on';
      const confirmWord = target === 'live' ? site.liveTarget.path.split('/').pop() : preview.confirmationText;
      if (String(data.get('confirmation') || '').trim() !== confirmWord) throw new Error(`Type ${confirmWord} exactly to confirm.`);
      if (scopes.database && target === 'dev' && preview.drift.length && !acknowledgeDrift) {
        throw new Error('The live database changed. Tick "Overwrite those live changes" or leave the database out of this push.');
      }
      if (scopes.database && target === 'live' && !acknowledgeDrift) {
        throw new Error('Pushing the database to live overwrites it. Tick "Overwrite live database changes", or leave the database out.');
      }
      return { scopes, confirmation: confirmWord, acknowledgeDrift, target };
    }
  });
  if (!options) return;
  try {
    const result = await runOperation(`Pushing ${site.name}`, (opId) => bridge.pushSite(site.id, { ...options, opId }));
    applyState(result);
    render();
    notify(`Pushed. Server backup ${result.backup} can be restored from the site's history.`);
    if (result.warnings?.length) alertDialog('Pushed with notes', result.warnings.join('\n'), 'Push complete');
  } catch (error) {
    // A push that failed after the server backup adds a history entry with Restore.
    await refreshState().catch(() => {});
    render();
    if (isRemoteMissing(error)) { await offerRemoteMissing(site); return; }
    alertDialog('The push did not finish', `${cleanIpcError(error)}\n\nIf the server was partly updated, use Restore in the site's history.`, 'Push failed');
  }
}

const PUBLISH_FOLDER_STATES = {
  missing: ['ok', 'New folder. Brain Press creates it.'],
  empty: ['ok', 'Empty folder. Brain Press publishes into it.'],
  nonempty: ['error', 'This folder already has files. Brain Press only publishes into a new or empty folder.'],
  notdir: ['error', 'That path is a file on the server, not a folder.'],
  noparent: ['error', 'The folder that should contain it does not exist on the server.'],
  symlink: ['error', 'Part of this path is a symbolic link. Choose another folder.']
};

async function openPublishDialog(site) {
  if (!state.accounts.length) {
    alertDialog('Add a cPanel account first', 'Publishing needs a cPanel account with SSH access. Add one under cPanel accounts.', 'Publish to cPanel');
    return;
  }
  let targets = null;
  let checkTimer = null;
  let checkSeq = 0;
  let urlEdited = false;
  const options = await openDialog({
    kicker: 'Publish to cPanel',
    title: `Publish ${site.name}`,
    submitLabel: 'Publish',
    danger: true,
    body: `
      <p class="dialog-text">Uploads this site's files and database to a <strong>new or empty folder</strong> on the server. Brain Press never publishes over existing files or database tables.</p>
      <div class="field-grid">
        <label class="field wide"${state.accounts.length > 1 ? '' : ' hidden'}><span>cPanel account</span><select name="accountId">${state.accounts.map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.label)}</option>`).join('')}</select></label>
        <label class="field wide"><span>Folder on the server</span><input name="path" required autocomplete="off" spellcheck="false" /><small class="field-hint" data-publish-state>Checking…</small></label>
        <label class="field wide"><span>Live URL</span><input name="url" required autocomplete="off" spellcheck="false" placeholder="https://example.com/${escapeHtml(site.slug)}" /><small class="field-hint">Links in the database are rewritten to this address.</small></label>
      </div>
      <fieldset class="scope-list"><legend>Database</legend>
        <div class="choice-list" role="radiogroup">
          <label class="choice-row"><input type="radio" name="dbMode" value="create" checked /><span><strong>Create a new database</strong><small data-create-hint>Brain Press creates a database and user in cPanel.</small></span></label>
          <label class="choice-row"><input type="radio" name="dbMode" value="existing" /><span><strong>Use an existing database</strong><small>One you made in cPanel. It must have no tables starting with ${escapeHtml(site.database?.tablePrefix || 'wp_')}.</small></span></label>
        </div>
        <div class="field-grid" data-existing-db hidden>
          <label class="field"><span>Database name</span><input name="dbName" autocomplete="off" spellcheck="false" /></label>
          <label class="field"><span>Database user</span><input name="dbUser" autocomplete="off" spellcheck="false" /></label>
          <label class="field wide"><span>Database password</span><input name="dbPassword" type="password" autocomplete="off" /></label>
        </div>
      </fieldset>
      <div class="field-grid"><label class="field wide"><span>Type <code class="confirm-term" data-confirm-term></code> to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>`,
    onOpen: (body) => {
      const submit = $('#action-submit');
      const accountSelect = $('select[name="accountId"]', body);
      const pathInput = $('input[name="path"]', body);
      const urlInput = $('input[name="url"]', body);
      const stateHint = $('[data-publish-state]', body);
      const createRadio = $('input[name="dbMode"][value="create"]', body);
      const existingRadio = $('input[name="dbMode"][value="existing"]', body);
      const account = () => state.accounts.find((entry) => entry.id === accountSelect.value) || state.accounts[0];
      const syncDatabaseMode = () => { $('[data-existing-db]', body).hidden = !existingRadio.checked; };
      const syncConfirm = () => { $('[data-confirm-term]', body).textContent = pathInput.value.trim().replace(/\/+$/, '').split('/').pop() || '…'; };
      const check = () => {
        clearTimeout(checkTimer);
        submit.disabled = true;
        stateHint.textContent = 'Checking the folder on the server…';
        stateHint.dataset.tone = '';
        const seq = ++checkSeq;
        checkTimer = setTimeout(async () => {
          try {
            const result = await bridge.publishTargets(account().id, pathInput.value.trim());
            if (seq !== checkSeq) return;
            targets = result;
            const [tone, text] = PUBLISH_FOLDER_STATES[result.folderState] || ['error', 'Brain Press could not check this folder.'];
            stateHint.textContent = text;
            stateHint.dataset.tone = tone;
            if (!urlEdited && result.suggestedUrl) urlInput.value = result.suggestedUrl;
            createRadio.disabled = !result.canCreateDatabase;
            $('[data-create-hint]', body).textContent = result.canCreateDatabase
              ? `Brain Press creates a database and user in cPanel${result.databaseRules?.prefix ? ` (names start with ${result.databaseRules.prefix})` : ''}.`
              : 'Not available: cPanel\'s uapi command cannot be used over SSH on this account.';
            if (!result.canCreateDatabase && createRadio.checked) {
              existingRadio.checked = true;
              syncDatabaseMode();
            }
            submit.disabled = tone !== 'ok';
          } catch (error) {
            if (seq !== checkSeq) return;
            targets = null;
            stateHint.textContent = cleanIpcError(error);
            stateHint.dataset.tone = 'error';
          }
        }, 500);
      };
      pathInput.value = `${account().webRoots?.[0] || 'public_html'}/${site.slug}`;
      syncConfirm();
      pathInput.addEventListener('input', () => { syncConfirm(); check(); });
      accountSelect.addEventListener('change', check);
      urlInput.addEventListener('input', () => { urlEdited = true; });
      body.addEventListener('change', (event) => { if (event.target.name === 'dbMode') syncDatabaseMode(); });
      check();
    },
    onSubmit: (form) => {
      const data = new FormData(form);
      const folder = String(data.get('path') || '').trim().replace(/\/+$/, '');
      const term = folder.split('/').pop();
      if (!targets || !['missing', 'empty'].includes(targets.folderState)) throw new Error('Choose a new or empty folder on the server.');
      if (String(data.get('confirmation') || '').trim() !== term) throw new Error(`Type ${term} exactly to confirm.`);
      const mode = data.get('dbMode') === 'existing' ? 'existing' : 'create';
      const database = mode === 'existing'
        ? { mode, name: String(data.get('dbName') || '').trim(), user: String(data.get('dbUser') || '').trim(), password: String(data.get('dbPassword') || '') }
        : { mode };
      if (mode === 'existing' && (!database.name || !database.user || !database.password)) throw new Error('Enter the database name, user, and password.');
      return {
        accountId: String(data.get('accountId') || state.accounts[0].id),
        path: folder,
        url: String(data.get('url') || '').trim(),
        database,
        confirmation: term
      };
    }
  });
  clearTimeout(checkTimer);
  checkSeq += 1;
  if (!options) return;
  try {
    const result = await runOperation(`Publishing ${site.name}`, (opId) => bridge.publishSite(site.id, { ...options, opId }));
    applyState(result);
    render();
    notify(`Published to ${options.path}. Push sends later changes.`);
    if (result.warnings?.length) alertDialog('Published with notes', result.warnings.join('\n'), 'Publish complete');
  } catch (error) {
    await refreshState().catch(() => {});
    alertDialog('The publish did not finish', cleanIpcError(error), 'Publish failed');
  }
}

// True when an update/push failed because the site no longer exists on the
// server (its wp-config.php is gone).
function isRemoteMissing(error) {
  return /is missing or not readable/i.test(cleanIpcError(error));
}

// The site was deleted on cPanel. Offer to re-publish it there, or delete the
// local copy, instead of leaving a dead link.
async function offerRemoteMissing(site) {
  const choice = await openDialog({
    kicker: 'Site not found on cPanel',
    title: `${site.name} is gone from the server`,
    danger: true,
    hideSubmit: true,
    body: `
      <p class="dialog-text">The server copy${site.remote?.path ? ` at <strong>${escapeHtml(site.remote.path)}</strong>` : ''} no longer exists, so Brain Press can't update this local copy from it. Your local files and database are untouched.</p>
      <p class="dialog-text">What would you like to do?</p>
      <div class="choice-actions">
        <button class="button button-primary" type="button" data-choice="publish"><span data-icon="upload"></span>Re-publish to cPanel…</button>
        <button class="button button-danger" type="button" data-choice="delete"><span data-icon="trash"></span>Delete the local copy…</button>
        <button class="button button-quiet" type="button" data-choice="cancel">Keep it, do nothing</button>
      </div>`,
    onOpen: (body) => {
      body.querySelectorAll('[data-choice]').forEach((button) => button.addEventListener('click', () => closeDialog(button.dataset.choice)));
    }
  });
  if (choice === 'publish') return openPublishDialog(site);
  if (choice === 'delete') return openDeleteDialog(site);
}

async function openRefreshDialog(site) {
  const options = await openDialog({
    kicker: 'Update Copy from cPanel',
    title: `Replace your local copy of ${site.name}?`,
    submitLabel: 'Update local copy',
    danger: true,
    body: `<p class="dialog-text">Brain Press downloads the current live site and replaces this local copy. Your local database is backed up first. Your local wp-config.php is kept.</p>
      <label class="checkbox-row"><input name="includeFiles" type="checkbox" checked /><span><strong>Files too</strong><small>Untick to refresh only the database. Local file edits that are not on the server will be overwritten if ticked.</small></span></label>`,
    onSubmit: (form) => ({ includeFiles: new FormData(form).get('includeFiles') === 'on' })
  });
  if (!options) return;
  try {
    const result = await runOperation(`Updating ${site.name}`, (opId) => bridge.refreshSite(site.id, { ...options, opId }));
    applyState(result);
    render();
    notify('Local copy updated from the server.');
  } catch (error) {
    if (isRemoteMissing(error)) { await offerRemoteMissing(site); return; }
    alertDialog('The update did not finish', `${error.message}\n\nYour previous local database is in Local backups.`, 'Update failed');
  }
}

async function openRestoreDialog(site, backupId) {
  const confirmation = site.remote.path.split('/').pop();
  const confirmed = await openDialog({
    kicker: 'Restore server backup',
    title: `Put the server back to ${backupId}?`,
    danger: true,
    submitLabel: 'Restore on the server',
    body: `<p class="dialog-text">The database and files saved before that change are put back on the server. The current server state is backed up first, so this can be undone too.</p>
      <div class="field-grid"><label class="field wide"><span>Type <code class="confirm-term">${escapeHtml(confirmation)}</code> to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>`,
    onSubmit: (form) => {
      if (String(new FormData(form).get('confirmation') || '').trim() !== confirmation) throw new Error(`Type ${confirmation} exactly to confirm.`);
      return true;
    }
  });
  if (!confirmed) return;
  try {
    applyState(await runOperation('Restoring the server backup', (opId) => bridge.restoreBackup(site.id, backupId, confirmation, opId)));
    render();
    notify('Server restored.');
  } catch (error) {
    alertDialog('The restore did not finish', error.message, 'Restore failed');
  }
}

async function openDeleteDialog(site) {
  const confirmed = await openDialog({
    kicker: 'Delete local site',
    title: `Delete ${site.name} from this computer?`,
    danger: true,
    submitLabel: 'Delete local site',
    body: `<p class="dialog-text">The site folder goes to the Recycle Bin and its local database is deleted. ${site.remote ? 'The live site on cPanel is not touched.' : ''}</p>
      <div class="field-grid"><label class="field wide"><span>Type <code class="confirm-term">${escapeHtml(site.slug)}</code> to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>`,
    onSubmit: async (form) => bridge.deleteSite(site.id, String(new FormData(form).get('confirmation') || '').trim())
  });
  if (!confirmed) return;
  applyState(confirmed);
  render();
  notify('Local site deleted.');
}

function describeServerPhp(php) {
  if (!php) return 'Unknown';
  const server = php.web
    ? `PHP ${php.web} (${php.handler} in .htaccess)`
    : php.cli ? `PHP ${php.cli} (command line; the web PHP may differ)` : 'Not detected';
  const detected = php.web || php.cli;
  const local = !php.local?.minor ? ''
    : php.local.matches ? ` · this copy will use PHP ${php.local.minor}`
      : detected ? ` · not bundled, so this copy will use PHP ${php.local.minor}`
        : ` · this copy will use PHP ${php.local.minor} (default)`;
  return `${server}${local}`;
}

// ---------- per-site tools
async function openPhpDialog(site) {
  let versions = [];
  const choice = await openDialog({
    kicker: 'PHP version',
    title: `PHP for ${site.name}`,
    submitLabel: 'Switch PHP',
    body: '<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Reading bundled PHP versions…</div>',
    onOpen: async () => {
      $('#action-submit').disabled = true;
      versions = await bridge.phpVersions();
      const live = site.remote?.phpVersion;
      setDialogBody(`
        <p class="dialog-text">Each site runs on its own PHP. ${live ? `The live server uses <strong>PHP ${escapeHtml(live)}</strong>.` : ''} ${site.running ? 'The site restarts on the new version.' : ''}</p>
        <div class="choice-list" role="radiogroup">${versions.map((entry) => `
          <label class="choice-row"><input type="radio" name="minor" value="${escapeHtml(entry.minor)}"${entry.minor === site.phpVersion ? ' checked' : ''} />
            <span><strong>PHP ${escapeHtml(entry.minor)}</strong><small>${escapeHtml(entry.version)}${entry.isDefault ? ' · default' : ''}${entry.minor === live ? ' · matches the live server' : ''}${entry.minor === site.phpVersion ? ' · current' : ''}</small></span></label>`).join('')}
        </div>
        <p class="dialog-text small">Settings for this site go in its own php.ini. <button class="link-button" type="button" data-edit-ini>Edit php.ini</button></p>`);
      $('[data-edit-ini]').addEventListener('click', () => bridge.editPhpIni(site.id).catch((error) => showDialogError(error.message)));
      $('#action-submit').disabled = false;
    },
    onSubmit: (form) => {
      const minor = new FormData(form).get('minor');
      if (!minor) throw new Error('Choose a PHP version.');
      return String(minor);
    }
  });
  if (!choice || choice === site.phpVersion) return;
  try {
    applyState(await runOperation(`Switching ${site.name} to PHP ${choice}`, () => bridge.setPhpVersion(site.id, choice)));
    render();
    notify(`${site.name} now runs on PHP ${choice}.`);
  } catch (error) {
    alertDialog('PHP was not changed', error.message, 'PHP version');
  }
}

async function openWordPressDialog(site) {
  const version = await openDialog({
    kicker: 'WordPress version',
    title: `WordPress for ${site.name}`,
    submitLabel: 'Change WordPress',
    danger: true,
    body: '<div class="panel-status"><span class="spinner" aria-hidden="true"></span>Asking WordPress.org for releases…</div>',
    onOpen: async () => {
      $('#action-submit').disabled = true;
      let releases = [];
      let listError = '';
      try {
        releases = await bridge.wordpressVersions();
      } catch (error) {
        listError = error.message;
      }
      setDialogBody(`
        <p class="dialog-text">This copy runs <strong>WordPress ${escapeHtml(site.wordpressVersion || 'unknown')}</strong>. The local database is backed up first, then the new core is downloaded from WordPress.org, checked against its checksums, and the database is updated. Themes, plugins, and uploads are not touched.</p>
        ${listError ? `<p class="inline-warning">${escapeHtml(listError)} You can still type a version.</p>` : ''}
        <div class="field-grid">
          <label class="field wide"><span>Version</span><select name="version">
            ${releases.map((release) => `<option value="${escapeHtml(release.version)}"${release.version === site.wordpressVersion ? ' disabled' : ''}>${escapeHtml(release.version)}${release.status === 'latest' ? ' (latest)' : ''}${release.insecure ? ' (insecure)' : ''}${release.version === site.wordpressVersion ? ' (current)' : ''}</option>`).join('')}
            <option value="">Another version…</option>
          </select></label>
          <label class="field wide" data-custom hidden><span>Exact version</span><input name="custom" placeholder="6.8.3" autocomplete="off" /></label>
        </div>
        <p class="dialog-text small">Going back to an older version can leave the database ahead of the code; the backup is in Local backups if you need it.</p>
        ${site.remote ? `<p class="inline-warning">This changes only the local copy. The live site keeps WordPress ${escapeHtml(site.remote.wordpressVersion || 'its version')} until you push with “WordPress core and other files” ticked.</p>` : ''}`);
      const select = $('#action-body select[name="version"]');
      const sync = () => { $('[data-custom]').hidden = select.value !== ''; };
      select.addEventListener('change', sync);
      select.value = releases.find((release) => release.version !== site.wordpressVersion)?.version ?? '';
      sync();
      $('#action-submit').disabled = false;
    },
    onSubmit: (form) => {
      const data = new FormData(form);
      const chosen = String(data.get('version') || data.get('custom') || '').trim();
      if (!/^\d+\.\d+(?:\.\d+)?$/.test(chosen)) throw new Error('Choose a version, or type one such as 6.8.3.');
      if (chosen === site.wordpressVersion) throw new Error(`This site already runs WordPress ${chosen}.`);
      return chosen;
    }
  });
  if (!version) return;
  try {
    applyState(await runOperation(`Installing WordPress ${version}`, (opId) => bridge.setWordPressVersion(site.id, version, opId)));
    render();
    notify(`${site.name} now runs WordPress ${version}. The previous database is in Local backups.`);
  } catch (error) {
    alertDialog('WordPress was not changed', `${error.message}\n\nThe database backup taken before the change is in Local backups.`, 'WordPress version');
  }
}

// Opens wp-admin already logged in. With several administrators, asks which.
async function loginAsAdmin(site) {
  notify(site.running ? 'Opening WordPress admin…' : `Starting ${site.name} and opening WordPress admin…`);
  const admins = await bridge.listAdmins(site.id);
  if (!admins.length) throw new Error('This site has no administrator accounts.');
  let userId = admins[0].id;
  if (admins.length > 1) {
    userId = await openDialog({
      kicker: 'Login as admin',
      title: 'Log in as which administrator?',
      submitLabel: 'Open WordPress admin',
      body: `<div class="choice-list" role="radiogroup">${admins.map((admin, index) => `
        <label class="choice-row"><input type="radio" name="user" value="${admin.id}"${index === 0 ? ' checked' : ''} />
          <span><strong>${escapeHtml(admin.name)}</strong><small>${escapeHtml(admin.login)}${admin.email ? ` · ${escapeHtml(admin.email)}` : ''}</small></span></label>`).join('')}</div>
        <p class="dialog-text small">Brain Press uses a one-time link that expires after a minute. No password is stored.</p>`,
      onSubmit: (form) => Number(new FormData(form).get('user'))
    });
    if (!userId) return;
  }
  const result = await bridge.loginAsAdmin(site.id, userId);
  applyState(result);
  render();
  notify(`Opened WordPress admin as ${result.user}.`);
}

async function openCreateDialog() {
  const created = await openDialog({
    kicker: 'New blank site',
    title: 'Give your site a name.',
    submitLabel: 'Create site',
    body: `<p class="dialog-text">A fresh WordPress install is created in ${escapeHtml(state.workspacePath)}. To work on a live site instead, pull it from a cPanel account.</p>
      <div class="field-grid"><label class="field wide"><span>Site name</span><input name="name" maxlength="60" placeholder="e.g. Studio North" autocomplete="off" required /></label></div>`,
    onSubmit: async (form) => bridge.createSite(new FormData(form).get('name'))
  });
  if (!created) return;
  applyState(created);
  setView('sites');
  notify('Site created. Start it and finish the WordPress setup in your browser.');
}

// ---------- git add-on
async function withGitProgress(message, operation) {
  if (gitBusyMessage) return null;
  gitBusyMessage = message;
  updateGitActivity();
  try {
    return await operation();
  } finally {
    gitBusyMessage = '';
    updateGitActivity();
  }
}

async function loadGitStatus(siteId) {
  const output = $('#git-output');
  if (!output) return;
  try {
    const result = await withGitProgress('Checking Git status…', async () => {
      const [status, branches] = await Promise.all([bridge.gitStatus(siteId), bridge.gitBranches(siteId)]);
      return { status, branches };
    });
    if (result === null || $('#git-output') !== output) return;
    output.textContent = result.status || 'Working tree clean';
    renderBranchBar(result.branches);
  } catch (error) {
    if ($('#git-output') === output) output.textContent = error.message;
  }
}

// Brain Press works on `staging` and publishes to `main` with a merge.
// (These are Git branches; they are not a staging site on cPanel.)
function renderBranchBar(info) {
  const bar = $('#git-branches');
  if (!bar || !info) return;
  const onMaster = info.current === 'master' && !info.staging;
  bar.innerHTML = `
    <span class="branch-chip is-current">${icon('branch')}${escapeHtml(info.current)}</span>
    ${info.main ? `<span class="branch-chip">${icon('branch')}main</span>` : ''}
    <span class="branch-actions">${onMaster
      ? `<button class="button button-primary button-small" data-action="git-rename" type="button">Rename master to staging</button>`
      : `<button class="button button-quiet button-small" data-action="git-merge" type="button"${info.current === 'staging' && info.hasCommits ? '' : ' disabled'}>${icon('merge')}Merge staging into main…</button>`}</span>`;
  updateGitActivity();
}

async function openMergeDialog(site) {
  const options = await openDialog({
    kicker: 'Git',
    title: 'Merge staging into main?',
    submitLabel: 'Merge into main',
    body: `<p class="dialog-text">Everything committed on <strong>staging</strong> goes into <strong>main</strong>. When main has no commits of its own, it simply moves forward; otherwise Brain Press makes a merge commit. If the same lines changed on both branches, nothing is merged and you see which files conflict.</p>
      <p class="dialog-text small">Commit your work first; uncommitted changes are not merged. These are Git branches, not a staging site on cPanel.</p>
      ${site.gitConnected ? '<label class="checkbox-row"><input name="push" type="checkbox" checked /><span><strong>Push both branches to the remote</strong><small>Sends staging and main to origin after the merge.</small></span></label>' : ''}`,
    onSubmit: (form) => ({ push: new FormData(form).get('push') === 'on' })
  });
  if (!options) return;
  const output = $('#git-output');
  try {
    const result = await withGitProgress(options.push ? 'Merging staging into main and pushing…' : 'Merging staging into main…', () => bridge.mergeStagingIntoMain(site.id, options));
    if (result === null) return;
    if (output && $('#git-output') === output) output.textContent = result.status;
    if (result.outcome === 'conflict') {
      alertDialog('Nothing was merged', `The same lines changed on staging and on main in:\n${result.conflicts.map((file) => `• ${file}`).join('\n')}\n\nThe merge was cancelled and you are still on staging. Bring staging up to date with those changes from main, commit, and merge again.`, 'Merge conflict');
    } else {
      const outcome = { created: 'main was created from staging', 'fast-forward': 'main moved forward to staging', merged: 'main now has a merge commit with staging' }[result.outcome];
      notify(`Done: ${outcome}${result.pushed ? '; both branches pushed' : ''}.`);
    }
    loadGitStatus(site.id);
  } catch (error) {
    alertDialog('The merge did not finish', error.message, 'Git');
  }
}

// ---------- actions
async function runSiteAction(action, target, siteId = selectedSiteId) {
  if (siteId && siteId !== selectedSiteId) {
    selectedSiteId = siteId;
    render();
  }
  const site = selectedSite();
  if (!site) return;
  const lifecycle = SITE_ACTIONS.has(action);
  if (lifecycle && siteBusy) return;
  if (lifecycle) {
    siteBusy = true;
    updateSiteActivity();
  }
  try {
    switch (action) {
      case 'start':
        notify(`Starting ${site.name}…`);
        applyState(await bridge.startSite(site.id));
        notify(`${site.name} is running at ${siteUrl(site)}`);
        pollRuntime();
        break;
      case 'stop':
        applyState(await bridge.stopSite(site.id));
        notify(`${site.name} has stopped.`);
        break;
      case 'restart':
        applyState(await bridge.restartSite(site.id));
        notify(`${site.name} restarted.`);
        break;
      case 'toggle': return runSiteAction(site.running ? 'stop' : 'start', target, site.id);
      case 'more': {
        const rect = target?.getBoundingClientRect();
        await bridge.siteContextMenu(site.id, rect?.left, rect?.bottom);
        return;
      }
      case 'folder': await bridge.openFolder(site.id); return;
      case 'open':
      case 'open-url': await bridge.openUrl(site.id); return;
      case 'open-live': await bridge.openLiveUrl(site.id); return;
      case 'admin': await loginAsAdmin(site); return;
      case 'php': await openPhpDialog(site); return;
      case 'wordpress': await openWordPressDialog(site); return;
      case 'plugins-reload': await loadPlugins(site); return;
      case 'plugins-off': {
        const confirmed = await openDialog({
          kicker: 'Plugins',
          title: `Deactivate every plugin in ${site.name}?`,
          submitLabel: 'Deactivate all',
          danger: true,
          body: '<p class="dialog-text">Useful when a plugin breaks the site and you are not sure which. Must-use plugins stay on. Turn plugins back on one at a time to find the culprit.</p>'
        });
        if (confirmed) await loadPlugins(site, () => bridge.deactivateAllPlugins(site.id));
        return;
      }
      case 'push': await (site.remote ? openPushDialog(site) : openPublishDialog(site)); return;
      case 'refresh': await openRefreshDialog(site); return;
      case 'delete': await openDeleteDialog(site); return;
      case 'backups': await bridge.openBackups(site.id); return;
      case 'db-export': {
        const file = await bridge.exportDatabase(site.id);
        if (file) notify(`Database exported to ${file}`);
        return;
      }
      case 'db-import': {
        const result = await bridge.importDatabase(site.id);
        if (result) notify('Database imported. The previous database is in Local backups.');
        return;
      }
      case 'git-enable':
        applyState(await bridge.enableGit(site.id));
        notify('Git enabled for this site.');
        break;
      case 'git-status': await loadGitStatus(site.id); return;
      case 'git-merge': await openMergeDialog(site); return;
      case 'git-rename': {
        const status = await withGitProgress('Renaming master to staging…', () => bridge.renameMasterToStaging(site.id));
        if (status !== null) notify('The master branch is now called staging.');
        await loadGitStatus(site.id);
        return;
      }
      case 'git-push':
      case 'git-pull': {
        const output = $('#git-output');
        const result = await withGitProgress(action === 'git-push' ? 'Pushing commits…' : 'Pulling changes…', () => (action === 'git-push' ? bridge.push(site.id) : bridge.pull(site.id)));
        if (result !== null && output && $('#git-output') === output) output.textContent = result || 'Working tree clean';
        return;
      }
      default:
        if (target?.dataset.restore) await openRestoreDialog(site, target.dataset.restore);
        return;
    }
    if (lifecycle) siteBusy = false;
    render();
  } catch (error) {
    notify(error.message, true);
  } finally {
    if (lifecycle && siteBusy) {
      siteBusy = false;
      updateSiteActivity();
    }
  }
}

async function chooseWorkspace() {
  try {
    applyState(await bridge.chooseWorkspace());
    render();
  } catch (error) {
    notify(error.message, true);
  }
}

function selectSite(siteId, { reveal = true } = {}) {
  selectedSiteId = siteId;
  if (view !== 'sites') setView('sites');
  else render();
  if (reveal) ui.sites.querySelector(`[data-site-id="${CSS.escape(siteId)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// Commands come from the application menu, its accelerators, and context menus.
async function runCommand({ command, siteId }) {
  if (ui.dialog.open || ui.progress.open) return;
  if (command.startsWith('view:')) return setView(command.slice(5));
  if (command.startsWith('site:')) {
    if (view !== 'sites' && !siteId) setView('sites');
    return runSiteAction(command.slice(5), null, siteId || selectedSiteId);
  }
  switch (command) {
    case 'new-site': return openCreateDialog();
    case 'add-account': return openAccountDialog(null);
    case 'choose-workspace': return chooseWorkspace();
    case 'find':
      if (view === 'settings') setView('sites');
      ui.search.focus();
      ui.search.select();
      return undefined;
    default: return undefined;
  }
}

// ---------- events
bridge.onCommand((payload) => { runCommand(payload).catch((error) => notify(error.message, true)); });
bridge.onTheme(applyTheme);

document.querySelectorAll('.menubar-item').forEach((button) => button.addEventListener('click', () => {
  const rect = button.getBoundingClientRect();
  bridge.popupMenu(button.dataset.menu, rect.left, rect.bottom);
}));

document.addEventListener('keydown', (event) => {
  // Alt+F/S/V/H open the title bar menus, as in a native menu bar.
  if (event.altKey && !event.ctrlKey && !event.shiftKey) {
    const menu = { f: 'file', s: 'sites', v: 'view', h: 'help' }[event.key.toLowerCase()];
    if (menu) {
      event.preventDefault();
      $(`.menubar-item[data-menu="${menu}"]`).click();
    }
    return;
  }
  if (event.key === 'Escape' && document.activeElement === ui.search && ui.search.value) {
    ui.search.value = '';
    ui.search.dispatchEvent(new Event('input'));
  }
});

document.querySelectorAll('.nav-item[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
$('#sidebar-sites').addEventListener('click', (event) => {
  const item = event.target.closest('[data-sidebar-site]');
  if (item) selectSite(item.dataset.sidebarSite);
});
$('#sidebar-sites').addEventListener('contextmenu', (event) => {
  const item = event.target.closest('[data-sidebar-site]');
  if (!item) return;
  event.preventDefault();
  selectSite(item.dataset.sidebarSite);
  bridge.siteContextMenu(item.dataset.sidebarSite, event.clientX, event.clientY);
});

$('#add-account').addEventListener('click', () => openAccountDialog(null));
$('#tool-add-account').addEventListener('click', () => openAccountDialog(null));
$('#new-site').addEventListener('click', openCreateDialog);
$('#tool-new-site').addEventListener('click', openCreateDialog);
for (const id of ['#go-pull', '#empty-pull', '#tool-pull']) $(id).addEventListener('click', () => setView('accounts'));
$('#site-tools').addEventListener('click', (event) => {
  const tool = event.target.closest('[data-tool]');
  if (tool && !tool.disabled) runSiteAction(tool.dataset.tool, tool);
});
$('#settings-change-workspace').addEventListener('click', chooseWorkspace);

$('#settings-update-actions').addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  try {
    if (button.id === 'update-check') {
      await applyUpdateState(await bridge.checkForUpdate());
    } else if (button.id === 'update-install') {
      await bridge.installUpdate();
    }
  } catch (error) {
    notify(cleanIpcError(error), true);
  }
});
document.querySelectorAll('[data-command="open-workspace"]').forEach((button) => button.addEventListener('click', () => bridge.openWorkspaceFolder()));

$('#db-pill').addEventListener('click', async () => {
  if (databaseStatus.running) return;
  try {
    notify('Starting MariaDB…');
    databaseStatus = await bridge.startDatabase();
    renderDatabasePill();
    notify('MariaDB is running.');
  } catch (error) {
    notify(error.message, true);
  }
});

ui.search.addEventListener('input', () => {
  searchQuery = ui.search.value;
  if (view === 'accounts') renderProjects();
  else renderSites();
});

$('#refresh-sites').addEventListener('click', async () => {
  try {
    await refreshState();
    notify('Workspace refreshed.');
  } catch (error) {
    notify(error.message, true);
  }
});

ui.accounts.addEventListener('click', (event) => {
  const row = event.target.closest('[data-account-id]');
  if (!row) return;
  selectedAccountId = row.dataset.accountId;
  renderAccounts();
  if (!discoveries.has(selectedAccountId)) loadProjects(selectedAccountId);
});

ui.projects.addEventListener('click', (event) => {
  const account = selectedAccount();
  if (!account) return;
  const actionButton = event.target.closest('[data-account-action]');
  if (actionButton) {
    const action = actionButton.dataset.accountAction;
    if (action === 'rescan') loadProjects(account.id);
    else if (action === 'edit') openAccountDialog(account);
    else if (action === 'remove') removeAccount(account);
    return;
  }
  const pull = event.target.closest('[data-pull-path]');
  if (pull) {
    openPullDialog(account.id, pull.dataset.pullPath);
    return;
  }
  const open = event.target.closest('[data-open-site]');
  if (open) selectSite(open.dataset.openSite);
});

ui.projects.addEventListener('change', (event) => {
  if (event.target.id !== 'show-folders') return;
  showFolders = event.target.checked;
  renderProjects();
});

ui.sites.addEventListener('click', (event) => {
  const row = event.target.closest('[data-site-id]');
  if (row) selectSite(row.dataset.siteId, { reveal: false });
});
ui.sites.addEventListener('dblclick', (event) => {
  const row = event.target.closest('[data-site-id]');
  if (!row) return;
  const site = state.sites.find((entry) => entry.id === row.dataset.siteId);
  runSiteAction(site?.running ? 'open' : 'start', null, row.dataset.siteId);
});
ui.sites.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('[data-site-id]');
  if (!row) return;
  event.preventDefault();
  selectSite(row.dataset.siteId, { reveal: false });
  bridge.siteContextMenu(row.dataset.siteId, event.clientX, event.clientY);
});
// Arrow keys move through the list; Enter starts or opens; Delete asks to delete.
ui.sites.addEventListener('keydown', (event) => {
  const sites = visibleSites();
  if (!sites.length) return;
  const index = Math.max(0, sites.findIndex((site) => site.id === selectedSiteId));
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = sites[Math.min(sites.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    selectSite(next.id);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runSiteAction(selectedSite()?.running ? 'open' : 'start');
  } else if (event.key === 'Delete') {
    event.preventDefault();
    runSiteAction('delete');
  }
});

ui.detail.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action], [data-restore]');
  if (button && !button.disabled) runSiteAction(button.dataset.action || 'restore', button);
});

$('#theme-grid').addEventListener('click', async (event) => {
  const card = event.target.closest('[data-theme-choice]');
  if (!card) return;
  try {
    await applyTheme(await bridge.setTheme(card.dataset.themeChoice));
  } catch (error) {
    notify(error.message, true);
  }
});

// Panels marked data-spotlight follow the pointer with a soft light (themes opt in).
document.addEventListener('pointermove', (event) => {
  const panel = event.target.closest?.('[data-spotlight]');
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  panel.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
  panel.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
}, { passive: true });

ui.detail.addEventListener('change', async (event) => {
  const toggle = event.target.closest('input[data-plugin]');
  const site = selectedSite();
  if (!toggle || !site) return;
  const { plugin } = toggle.dataset;
  const active = toggle.checked;
  await loadPlugins(site, () => bridge.setPluginActive(site.id, plugin, active));
  if (pluginState.status === 'ready') notify(`${plugin} ${active ? 'activated' : 'deactivated'}.`);
});

ui.detail.addEventListener('submit', async (event) => {
  event.preventDefault();
  const site = selectedSite();
  if (!site) return;
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    if (form.id === 'git-form') {
      // Read the field first: busy Git disables it, and FormData skips disabled fields.
      const remote = new FormData(form).get('remote');
      const next = await withGitProgress('Connecting the Git remote…', () => bridge.connectGit(site.id, remote));
      if (!next) return;
      applyState(next);
      notify('Git remote connected.');
      render();
    } else if (form.id === 'commit-form') {
      const message = new FormData(form).get('message');
      const status = await withGitProgress('Saving a local Git commit…', () => bridge.commit(site.id, message));
      if (status === null) return;
      form.reset();
      const output = $('#git-output');
      if (output) output.textContent = status || 'Working tree clean';
      notify('Checkpoint committed locally.');
      loadGitStatus(site.id);
    }
  } catch (error) {
    notify(error.message, true);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
});

hydrateIcons();
new MutationObserver(() => hydrateIcons()).observe(document.body, { childList: true, subtree: true });

Promise.all([bridge.getInfo().then((info) => { appInfo = info; }), refreshState()])
  .then(() => {
    setView(state.sites.length && !state.accounts.length ? 'sites' : 'accounts');
    if (state.migratedFrom) notify('PressDock is now Brain Press. Your accounts, sites, and backups were brought across.');
  })
  .catch((error) => notify(error.message, true));
pollRuntime();
setInterval(pollRuntime, 4000);

// Updates arrive on their own; Settings and the toast follow along.
bridge.onUpdate((snapshot) => { applyUpdateState(snapshot); });
bridge.updateStatus().then((snapshot) => applyUpdateState(snapshot)).catch(() => {});
