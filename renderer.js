const bridge = window.brainpress;
const $ = (selector, root = document) => root.querySelector(selector);

const ui = {
  sites: $('#sites-list'),
  detail: $('#site-detail'),
  empty: $('#empty-state'),
  accounts: $('#accounts-list'),
  accountsEmpty: $('#accounts-empty'),
  projects: $('#projects-panel'),
  toast: $('#toast'),
  dialog: $('#action-dialog'),
  dialogForm: $('#action-form'),
  progress: $('#progress-dialog')
};

let state = { workspacePath: '', sites: [], accounts: [], runtime: null };
let view = 'accounts';
let selectedSiteId = null;
let selectedAccountId = null;
let projectFilter = '';
let showFolders = false;
let siteBusy = false;
let gitBusyMessage = '';
let toastTimer;
const discoveries = new Map();
const SITE_ACTIONS = new Set(['start', 'stop', 'restart']);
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
  error.textContent = message;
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

function alertDialog(title, message, kicker = 'PLEASE REVIEW') {
  return openDialog({
    kicker,
    title,
    submitLabel: 'OK',
    body: `<p class="dialog-text preline">${escapeHtml(message)}</p>`
  });
}

// ---------- progress for long operations
let progressUnsubscribe = null;

async function runOperation(title, operation) {
  const log = $('#progress-log');
  log.innerHTML = '';
  $('#progress-title').textContent = title;
  $('#progress-message').textContent = 'Starting…';
  let lastMessage = '';
  progressUnsubscribe?.();
  progressUnsubscribe = bridge.onProgress((event) => {
    const message = event.bytes ? `${event.message} · ${formatBytes(event.bytes)}` : event.message;
    $('#progress-message').textContent = message;
    if (event.message !== lastMessage) {
      lastMessage = event.message;
      const item = document.createElement('li');
      item.textContent = event.message;
      log.appendChild(item);
      log.scrollTop = log.scrollHeight;
    }
  });
  ui.progress.showModal();
  try {
    return await operation();
  } finally {
    progressUnsubscribe?.();
    progressUnsubscribe = null;
    ui.progress.close();
  }
}
ui.progress.addEventListener('cancel', (event) => event.preventDefault());

// ---------- rendering
function render() {
  const sites = state.sites || [];
  const accounts = state.accounts || [];
  $('#nav-site-count').textContent = sites.length;
  $('#nav-account-count').textContent = accounts.length;
  $('#heading-site-count').textContent = String(sites.length).padStart(2, '0');
  $('#heading-account-count').textContent = String(accounts.length).padStart(2, '0');
  $('#total-sites').textContent = sites.length;
  $('#running-sites').textContent = sites.filter((site) => site.running).length;
  $('#linked-sites').textContent = sites.filter((site) => site.remote).length;
  $('#workspace-path').textContent = state.workspacePath || 'Choose a local folder';
  const runtime = state.runtime;
  $('#runtime-label').textContent = runtime?.php?.valid
    ? `PHP ${runtime.php.version}${runtime.wpcli ? ' · WP-CLI' : ''} ready`
    : 'Runtime needs setup';
  document.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.view === view));
  $('#view-accounts').hidden = view !== 'accounts';
  $('#view-sites').hidden = view !== 'sites';
  $('#breadcrumb-view').textContent = view === 'accounts' ? 'cPanel accounts' : 'Local sites';
  renderAccounts();
  renderSites();
}

function renderAccounts() {
  const accounts = state.accounts || [];
  ui.accountsEmpty.hidden = accounts.length > 0;
  ui.accounts.innerHTML = accounts.map((account) => {
    const discovery = discoveries.get(account.id);
    const count = discovery?.data ? discovery.data.projects.filter((project) => project.wordpress).length : null;
    return `
    <button class="account-row${account.id === selectedAccountId ? ' is-selected' : ''}" data-account-id="${escapeHtml(account.id)}" type="button">
      <span class="account-tile" aria-hidden="true">cP</span>
      <span class="account-text"><strong>${escapeHtml(account.label)}</strong><small>${escapeHtml(account.username)}@${escapeHtml(account.host)}${account.port !== 22 ? `:${escapeHtml(account.port)}` : ''}</small></span>
      <span class="account-meta">${count === null ? (account.hostKeyFingerprint ? 'Verified' : 'New') : `${count} site${count === 1 ? '' : 's'}`}</span>
    </button>`;
  }).join('');
  renderProjects();
}

function renderProjects() {
  const account = selectedAccount();
  if (!account) {
    ui.projects.innerHTML = '<div class="detail-empty"><span class="detail-empty-mark" aria-hidden="true">◌</span><h3>No account selected.</h3><p>Add a cPanel account to see the WordPress projects inside public_html.</p></div>';
    return;
  }
  const discovery = discoveries.get(account.id) || { status: 'idle' };
  const head = `
    <div class="projects-head">
      <div><h3>${escapeHtml(account.label)}</h3><small>${escapeHtml(account.username)}@${escapeHtml(account.host)} · scanning ${escapeHtml(account.webRoots.join(', '))}</small></div>
      <div class="detail-actions">
        <button class="text-button" data-account-action="rescan" type="button"${discovery.status === 'loading' ? ' disabled' : ''}>↻ Rescan</button>
        <button class="text-button" data-account-action="edit" type="button">Edit</button>
        <button class="text-button danger-text" data-account-action="remove" type="button">Remove</button>
      </div>
    </div>`;
  if (discovery.status === 'loading') {
    ui.projects.innerHTML = `${head}<div class="projects-status"><span class="spinner" aria-hidden="true"></span>Connecting and scanning folders…</div>`;
    return;
  }
  if (discovery.status === 'error') {
    ui.projects.innerHTML = `${head}<div class="projects-status is-error"><p>${escapeHtml(discovery.error)}</p><button class="button button-quiet" data-account-action="rescan" type="button">Try again</button></div>`;
    return;
  }
  if (discovery.status !== 'ready') {
    ui.projects.innerHTML = `${head}<div class="projects-status"><p>Scan this account to list its WordPress projects.</p><button class="button button-primary" data-account-action="rescan" type="button">Scan now</button></div>`;
    return;
  }
  const filter = projectFilter.trim().toLowerCase();
  const all = discovery.data.projects;
  const projects = all
    .filter((project) => showFolders || project.wordpress)
    .filter((project) => !filter || project.path.toLowerCase().includes(filter))
    .sort((a, b) => Number(b.wordpress) - Number(a.wordpress) || a.path.localeCompare(b.path, undefined, { numeric: true }));
  const wordpressCount = all.filter((project) => project.wordpress).length;
  const missing = discovery.data.missingRoots.length
    ? `<p class="inline-warning">Not found on the server: ${escapeHtml(discovery.data.missingRoots.join(', '))}</p>` : '';
  ui.projects.innerHTML = `${head}
    <div class="projects-toolbar">
      <input id="project-filter" type="search" placeholder="Filter ${wordpressCount} WordPress site${wordpressCount === 1 ? '' : 's'}…" value="${escapeHtml(projectFilter)}" aria-label="Filter projects" />
      <label class="checkbox-inline"><input id="show-folders" type="checkbox"${showFolders ? ' checked' : ''} /> Show other folders</label>
      <span class="toolbar-note">Scanned ${escapeHtml(formatDate(discovery.data.scannedAt))}</span>
    </div>
    ${missing}
    <div class="projects-table-head"><span>PROJECT</span><span>WORDPRESS</span><span>LOCAL COPY</span><span></span></div>
    <div class="projects-list">${projects.map((project) => `
      <div class="project-row${project.wordpress ? '' : ' is-folder'}">
        <span class="project-name"><strong>${escapeHtml(project.name)}${project.isRoot ? ' <em>(root)</em>' : ''}</strong><small>${escapeHtml(project.path)}</small></span>
        <span>${project.wordpress ? escapeHtml(project.version || 'Unknown') : '<span class="muted">Not WordPress</span>'}</span>
        <span>${project.localSiteId ? `<button class="link-button" data-open-site="${escapeHtml(project.localSiteId)}" type="button">${escapeHtml(project.localSiteName)} ↗</button>` : '<span class="muted">—</span>'}</span>
        <span class="row-actions">${project.wordpress && project.configLocation !== 'none'
          ? `<button class="button button-small" data-pull-path="${escapeHtml(project.path)}" type="button">${project.localSiteId ? 'Pull again' : 'Pull'}</button>`
          : project.wordpress ? '<span class="muted" title="wp-config.php was not found">No wp-config</span>' : ''}</span>
      </div>`).join('') || '<div class="projects-status"><p>No projects match this filter.</p></div>'}
    </div>`;
}

function renderSites() {
  const sites = state.sites || [];
  ui.empty.hidden = sites.length > 0;
  ui.sites.innerHTML = sites.map((site) => {
    const account = accountForSite(site);
    const lastSync = site.remote?.lastPushedAt || site.remote?.pulledAt || site.createdAt;
    return `
    <button class="site-row${site.id === selectedSiteId ? ' is-selected' : ''}" data-site-id="${escapeHtml(site.id)}" type="button" aria-label="Select ${escapeHtml(site.name)}">
      <span class="site-name-wrap"><span class="site-tile">W</span><span><span class="site-name">${escapeHtml(site.name)}</span><span class="site-path">${escapeHtml(site.slug)}</span></span></span>
      <span class="status-pill${site.running ? ' running' : ''}">${site.running ? 'Running' : 'Stopped'}</span>
      <span class="remote-state${site.remote ? ' linked' : ''}">${site.remote ? `${escapeHtml(account?.label || site.remote.host)} · ${escapeHtml(site.remote.path.split('/').pop())}` : 'Local only'}</span>
      <span class="last-opened">${escapeHtml(formatDate(lastSync))}</span><span class="row-more" aria-hidden="true">···</span>
    </button>`;
  }).join('');
  renderDetail();
}

function renderRemoteSection(site) {
  if (!site.remote) {
    return `<div class="detail-section"><div class="detail-section-title"><strong>cPanel</strong><span>LOCAL ONLY</span></div>
      <p class="detail-note">This site was created locally. Pull a project from a cPanel account to get a site you can push back.</p></div>`;
  }
  const account = accountForSite(site);
  const history = (site.remote.history || []).slice(0, 6).map((entry) => `
    <li><span class="history-type type-${escapeHtml(entry.type)}">${escapeHtml(entry.type)}</span>
      <span class="history-text">${escapeHtml(entry.message || '')}<small>${escapeHtml(formatDate(entry.at))}</small></span>
      ${entry.remoteBackup ? `<button class="link-button" data-restore="${escapeHtml(entry.remoteBackup)}" type="button" title="Put the server back to how it was before this ${escapeHtml(entry.type)}">Restore</button>` : ''}</li>`).join('');
  return `<div class="detail-section"><div class="detail-section-title"><strong>cPanel</strong><span>${account ? 'LINKED' : 'ACCOUNT MISSING'}</span></div>
    ${account ? '' : `<p class="inline-warning">Add the cPanel account ${escapeHtml(site.remote.username)}@${escapeHtml(site.remote.host)} again to push or refresh.</p>`}
    <dl class="remote-facts">
      <dt>Account</dt><dd>${escapeHtml(account?.label || `${site.remote.username}@${site.remote.host}`)}</dd>
      <dt>Folder</dt><dd>${escapeHtml(site.remote.path)}</dd>
      <dt>Live URL</dt><dd><button class="link-button" data-action="open-live" type="button">${escapeHtml(site.remote.url)} ↗</button></dd>
      <dt>Pulled</dt><dd>${escapeHtml(formatDate(site.remote.pulledAt))}</dd>
      <dt>Pushed</dt><dd>${escapeHtml(formatDate(site.remote.lastPushedAt))}</dd>
    </dl>
    <div class="remote-actions">
      <button class="button button-primary button-small" data-action="push" type="button"${account ? '' : ' disabled'}>Push to cPanel…</button>
      <button class="button button-quiet button-small" data-action="refresh" type="button"${account ? '' : ' disabled'}>Refresh from cPanel…</button>
    </div>
    ${history ? `<ol class="history-list">${history}</ol>` : ''}
  </div>`;
}

function renderGitSection(site) {
  if (!site.gitRepository) {
    return `<details class="detail-section addon"><summary><strong>Git</strong><span>ADD-ON · OFF</span></summary>
      <p class="detail-note">Optional version control for this site's files. Pushing to cPanel does not need Git.</p>
      <button class="button button-quiet button-small" data-action="git-enable" type="button">Enable Git for this site</button></details>`;
  }
  return `<details class="detail-section addon" id="git-details"><summary><strong>Git</strong><span>ADD-ON · ${site.gitConnected ? 'REMOTE CONNECTED' : 'LOCAL'}</span></summary>
    <form class="git-form" id="git-form"><input name="remote" type="text" inputmode="url" placeholder="HTTPS, ssh://, or git@host:path" aria-label="Git remote URL" /><button type="submit">Connect</button></form>
    <div class="git-activity" id="git-activity" role="status" aria-live="polite"${gitBusyMessage ? '' : ' hidden'}><span class="git-activity-track" role="progressbar" aria-label="Git operation in progress"><span></span></span><span class="git-activity-label">${escapeHtml(gitBusyMessage)}</span></div>
    <pre class="git-output" id="git-output">Open to load Git status.</pre>
    <div class="git-sync-actions"><button class="text-button" data-git-action data-action="git-status" type="button">↻ Status</button><button class="text-button" data-git-action data-action="git-pull" type="button">↓ Pull</button><button class="text-button" data-git-action data-action="git-push" type="button">↑ Push</button></div>
    <form class="commit-form" id="commit-form"><input name="message" maxlength="120" placeholder="Describe your changes" aria-label="Commit message" /><button type="submit">Commit</button></form>
  </details>`;
}

function renderDetail() {
  const site = selectedSite();
  if (!site) {
    ui.detail.innerHTML = '<div class="detail-empty"><span class="detail-empty-mark" aria-hidden="true">↗</span><h3>A little room to focus.</h3><p>Select a site to run it, push it to cPanel, or refresh it from the server.</p></div>';
    return;
  }
  const gitWasOpen = $('#git-details')?.open;
  ui.detail.innerHTML = `
    <div class="detail-head"><div class="detail-title"><span class="site-tile">W</span><div><h3>${escapeHtml(site.name)}</h3><small>${site.running ? 'Local site is running' : 'Local site is stopped'}</small></div></div><div class="detail-actions"><button class="small-icon-button" data-action="folder" title="Open site folder" aria-label="Open site folder">▱</button><button class="small-icon-button" data-action="${site.running ? 'stop' : 'start'}" title="${site.running ? 'Stop site' : 'Start site'}" aria-label="${site.running ? 'Stop site' : 'Start site'}">${site.running ? '■' : '▶'}</button><button class="small-icon-button" data-action="restart" title="Restart site" aria-label="Restart site">↻</button></div></div>
    <div class="site-url"><span>LOCAL URL</span><span>${escapeHtml(siteUrl(site).replace(/^https?:\/\//, ''))}</span><button data-action="open-url" type="button">Open ↗</button></div>
    <div class="detail-meta"><span>WordPress / PHP</span><strong>${escapeHtml(site.wordpressVersion || 'Unknown')} / ${escapeHtml(site.phpVersion || 'Bundled')}</strong></div>
    ${renderRemoteSection(site)}
    <div class="detail-section"><div class="detail-section-title"><strong>Local database</strong><span>${escapeHtml(site.database?.name || '')}</span></div>
      <div class="remote-actions"><button class="text-button" data-action="db-export" type="button">↓ Export…</button><button class="text-button" data-action="db-import" type="button">↑ Import…</button><button class="text-button" data-action="backups" type="button">Local backups</button></div></div>
    ${renderGitSection(site)}
    <div class="detail-section danger-zone"><button class="text-button danger-text" data-action="delete" type="button">Delete this local site…</button></div>`;
  const details = $('#git-details');
  if (details) {
    if (gitWasOpen) {
      details.open = true;
      loadGitStatus(site.id);
    }
    details.addEventListener('toggle', () => { if (details.open) loadGitStatus(site.id); });
  }
  updateGitActivity();
  updateSiteActivity();
}

function updateSiteActivity() {
  ui.detail.querySelectorAll('[data-action="start"], [data-action="stop"], [data-action="restart"]')
    .forEach((control) => { control.disabled = siteBusy; });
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
  view = next;
  render();
  if (view === 'accounts') {
    const account = selectedAccount();
    if (account && !discoveries.has(account.id)) loadProjects(account.id);
  }
}

// ---------- accounts
function accountForm(account) {
  const isKey = account?.authType === 'key';
  return `
    <p class="dialog-text">Brain Press signs in over SSH with your cPanel username. Your password or key passphrase is encrypted with Windows credential protection on this computer.</p>
    <div class="field-grid">
      <label class="field wide"><span>Name</span><input name="label" maxlength="60" placeholder="Main hosting" value="${escapeHtml(account?.label || '')}" /></label>
      <label class="field"><span>Server name</span><input name="host" required placeholder="server123.yourhost.com" value="${escapeHtml(account?.host || '')}" /></label>
      <label class="field"><span>SSH port</span><input name="port" type="number" min="1" max="65535" value="${escapeHtml(account?.port || 22)}" /></label>
      <label class="field"><span>cPanel username</span><input name="username" required placeholder="account" value="${escapeHtml(account?.username || '')}" /></label>
      <label class="field"><span>Sign in with</span><select name="authType"><option value="password"${isKey ? '' : ' selected'}>Password</option><option value="key"${isKey ? ' selected' : ''}>SSH key</option></select></label>
      <label class="field wide key-only"${isKey ? '' : ' hidden'}><span>Private key file</span><span class="input-with-button"><input name="privateKeyPath" placeholder="C:\\Users\\you\\.ssh\\id_ed25519" value="${escapeHtml(account?.privateKeyPath || '')}" /><button class="button button-quiet button-small" type="button" data-choose-key>Browse…</button></span></label>
      <label class="field wide"><span class="secret-label">${isKey ? 'Key passphrase (if any)' : 'cPanel password'}</span><input name="secret" type="password" autocomplete="off" placeholder="${account ? 'Leave blank to keep the saved one' : ''}" /></label>
      <label class="field wide"><span>Folders to scan</span><input name="webRoots" value="${escapeHtml((account?.webRoots || ['public_html']).join(', '))}" /><small class="field-hint">Separate with commas. Add addon-domain folders such as example2.com if they live outside public_html.</small></label>
    </div>`;
}

function wireAccountForm(body) {
  const authType = $('select[name="authType"]', body);
  const syncAuth = () => {
    const isKey = authType.value === 'key';
    $('.key-only', body).hidden = !isKey;
    $('.secret-label', body).textContent = isKey ? 'Key passphrase (if any)' : 'cPanel password';
  };
  authType.addEventListener('change', syncAuth);
  $('[data-choose-key]', body).addEventListener('click', async () => {
    const file = await bridge.chooseKeyFile();
    if (file) $('input[name="privateKeyPath"]', body).value = file;
  });
}

async function openAccountDialog(account) {
  const saved = await openDialog({
    kicker: account ? 'EDIT CPANEL ACCOUNT' : 'NEW CPANEL ACCOUNT',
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
    kicker: 'VERIFY THE SERVER',
    title: 'Is this your server?',
    submitLabel: 'Trust this server',
    body: `<p class="dialog-text">This is the first time Brain Press connects to <strong>${escapeHtml(account.host)}</strong>. Check that the fingerprint below matches the one your host shows (in WHM, in your host's documentation, or from support). Brain Press will refuse to connect if it ever changes.</p>
      <code class="fingerprint">${escapeHtml(fingerprint)}</code>`
  });
}

async function loadProjects(accountId) {
  const account = state.accounts.find((entry) => entry.id === accountId);
  if (!account) return;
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
    kicker: 'REMOVE ACCOUNT',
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
    kicker: 'PULL FROM CPANEL',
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
          </dl>
          ${inspection.warnings.map((warning) => `<p class="inline-warning">${escapeHtml(warning)}</p>`).join('')}
          ${existing ? '<p class="inline-warning">You already have a local copy of this project. Pulling again creates a second copy; use "Refresh from cPanel" on the existing site to update it instead.</p>' : ''}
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
    const result = await runOperation(`Pulling ${remotePath.split('/').pop()}`, () => bridge.pullProject(request));
    applyState(result);
    const discovery = discoveries.get(accountId);
    if (discovery?.status === 'ready') {
      discovery.data.projects = discovery.data.projects.map((project) => project.path === remotePath
        ? { ...project, localSiteId: result.selectedSiteId, localSiteName: request.name } : project);
    }
    setView('sites');
    notify('Pulled. Start the site to open it in your browser.');
    if (result.warnings?.length) alertDialog('Pulled with notes', result.warnings.join('\n'), 'PULL COMPLETE');
  } catch (error) {
    alertDialog('The pull did not finish', error.message, 'PULL FAILED');
  }
}

// ---------- push, refresh, restore
async function openPushDialog(site) {
  let preview;
  const options = await openDialog({
    kicker: 'PUSH TO CPANEL',
    title: `Push ${site.name}`,
    submitLabel: 'Back up server and push',
    danger: true,
    body: '<div class="projects-status"><span class="spinner" aria-hidden="true"></span>Checking the live site for changes since your last sync…</div>',
    onOpen: async () => {
      const submit = $('#action-submit');
      submit.disabled = true;
      try {
        preview = await bridge.pushPreview(site.id);
        const drift = preview.drift.length
          ? `<div class="drift-box"><strong>The live site changed since you pulled it</strong><ul>${preview.drift.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
             <label class="checkbox-row"><input name="acknowledgeDrift" type="checkbox" /><span><strong>Overwrite those live changes</strong><small>Needed only when pushing the database. Leave the database unchecked to push files only.</small></span></label></div>`
          : '<p class="ok-note">No changes on the live site since your last sync.</p>';
        const scopeDefaults = { database: true, themes: true, plugins: true, uploads: false, core: false };
        setDialogBody(`
          <p class="dialog-text">From <strong>${escapeHtml(preview.localUrl)}</strong> to <strong>${escapeHtml(preview.remoteUrl)}</strong> (${escapeHtml(preview.accountLabel)} · ${escapeHtml(preview.remotePath)}). The server is backed up first, and URLs are rewritten for the live site.</p>
          ${preview.prefixMismatch ? '<p class="inline-warning">The server now uses a different table prefix. Pushing is blocked; pull the site again.</p>' : ''}
          ${drift}
          ${preview.warnings.map((warning) => `<p class="inline-warning">${escapeHtml(warning)}</p>`).join('')}
          <fieldset class="scope-list"><legend>What to push</legend>
            ${Object.entries(PUSH_SCOPE_LABELS).map(([scope, [label, hint]]) => `<label class="checkbox-row"><input name="scope-${scope}" type="checkbox"${scopeDefaults[scope] ? ' checked' : ''} /><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(hint)}</small></span></label>`).join('')}
          </fieldset>
          <div class="field-grid"><label class="field wide"><span>Type ${escapeHtml(preview.confirmationText)} to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>
          <p class="dialog-text small">Files you deleted locally are not deleted on the server. wp-config.php and .htaccess on the server are never changed.</p>`);
        submit.disabled = Boolean(preview.prefixMismatch);
        $('#action-body input[name="confirmation"]')?.focus();
      } catch (error) {
        setDialogBody('');
        showDialogError(error.message);
      }
    },
    onSubmit: (form) => {
      const data = new FormData(form);
      const scopes = Object.fromEntries(Object.keys(PUSH_SCOPE_LABELS).map((scope) => [scope, data.get(`scope-${scope}`) === 'on']));
      if (!Object.values(scopes).some(Boolean)) throw new Error('Choose at least one part of the site to push.');
      if (String(data.get('confirmation') || '').trim() !== preview.confirmationText) throw new Error(`Type ${preview.confirmationText} exactly to confirm.`);
      const acknowledgeDrift = data.get('acknowledgeDrift') === 'on';
      if (scopes.database && preview.drift.length && !acknowledgeDrift) {
        throw new Error('The live database changed. Tick "Overwrite those live changes" or leave the database out of this push.');
      }
      return { scopes, confirmation: preview.confirmationText, acknowledgeDrift };
    }
  });
  if (!options) return;
  try {
    const result = await runOperation(`Pushing ${site.name}`, () => bridge.pushSite(site.id, options));
    applyState(result);
    render();
    notify(`Pushed. Server backup ${result.backup} can be restored from the site's history.`);
    if (result.warnings?.length) alertDialog('Pushed with notes', result.warnings.join('\n'), 'PUSH COMPLETE');
  } catch (error) {
    alertDialog('The push did not finish', `${error.message}\n\nIf the server was partly updated, use Restore in the site's history.`, 'PUSH FAILED');
  }
}

async function openRefreshDialog(site) {
  const options = await openDialog({
    kicker: 'REFRESH FROM CPANEL',
    title: `Replace your local copy of ${site.name}?`,
    submitLabel: 'Refresh local copy',
    danger: true,
    body: `<p class="dialog-text">Brain Press downloads the current live site and replaces this local copy. Your local database is backed up first. Your local wp-config.php is kept.</p>
      <label class="checkbox-row"><input name="includeFiles" type="checkbox" checked /><span><strong>Files too</strong><small>Untick to refresh only the database. Local file edits that are not on the server will be overwritten if ticked.</small></span></label>`,
    onSubmit: (form) => ({ includeFiles: new FormData(form).get('includeFiles') === 'on' })
  });
  if (!options) return;
  try {
    const result = await runOperation(`Refreshing ${site.name}`, () => bridge.refreshSite(site.id, options));
    applyState(result);
    render();
    notify('Local copy refreshed from the server.');
  } catch (error) {
    alertDialog('The refresh did not finish', `${error.message}\n\nYour previous local database is in Local backups.`, 'REFRESH FAILED');
  }
}

async function openRestoreDialog(site, backupId) {
  const confirmation = site.remote.path.split('/').pop();
  const confirmed = await openDialog({
    kicker: 'RESTORE SERVER BACKUP',
    title: `Put the server back to ${backupId}?`,
    danger: true,
    submitLabel: 'Restore on the server',
    body: `<p class="dialog-text">The database and files saved before that change are put back on the server. The current server state is backed up first, so this can be undone too.</p>
      <div class="field-grid"><label class="field wide"><span>Type ${escapeHtml(confirmation)} to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>`,
    onSubmit: (form) => {
      if (String(new FormData(form).get('confirmation') || '').trim() !== confirmation) throw new Error(`Type ${confirmation} exactly to confirm.`);
      return true;
    }
  });
  if (!confirmed) return;
  try {
    applyState(await runOperation('Restoring the server backup', () => bridge.restoreBackup(site.id, backupId, confirmation)));
    render();
    notify('Server restored.');
  } catch (error) {
    alertDialog('The restore did not finish', error.message, 'RESTORE FAILED');
  }
}

async function openDeleteDialog(site) {
  const confirmed = await openDialog({
    kicker: 'DELETE LOCAL SITE',
    title: `Delete ${site.name} from this computer?`,
    danger: true,
    submitLabel: 'Delete local site',
    body: `<p class="dialog-text">The site folder goes to the Recycle Bin and its local database is deleted. ${site.remote ? 'The live site on cPanel is not touched.' : ''}</p>
      <div class="field-grid"><label class="field wide"><span>Type ${escapeHtml(site.slug)} to confirm</span><input name="confirmation" autocomplete="off" required /></label></div>`,
    onSubmit: async (form) => bridge.deleteSite(site.id, String(new FormData(form).get('confirmation') || '').trim())
  });
  if (!confirmed) return;
  applyState(confirmed);
  render();
  notify('Local site deleted.');
}

async function openCreateDialog() {
  const created = await openDialog({
    kicker: 'NEW BLANK SITE',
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
    const result = await withGitProgress('Checking Git status…', () => bridge.gitStatus(siteId));
    if (result !== null && $('#git-output') === output) output.textContent = result || 'Working tree clean';
  } catch (error) {
    if ($('#git-output') === output) output.textContent = error.message;
  }
}

// ---------- actions
async function runSiteAction(action, target) {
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
        notify('Starting the local WordPress environment…');
        applyState(await bridge.startSite(site.id));
        notify(`${site.name} is running at ${siteUrl(site)}`);
        break;
      case 'stop':
        applyState(await bridge.stopSite(site.id));
        notify(`${site.name} has stopped.`);
        break;
      case 'restart':
        applyState(await bridge.restartSite(site.id));
        notify(`${site.name} restarted.`);
        break;
      case 'folder': await bridge.openFolder(site.id); return;
      case 'open-url': await bridge.openUrl(site.id); return;
      case 'open-live': await bridge.openLiveUrl(site.id); return;
      case 'push': await openPushDialog(site); return;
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

// ---------- events
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
$('#add-account').addEventListener('click', () => openAccountDialog(null));
$('#new-site').addEventListener('click', openCreateDialog);
$('#go-pull').addEventListener('click', () => setView('accounts'));
$('#empty-pull').addEventListener('click', () => setView('accounts'));

document.querySelectorAll('#choose-workspace, #change-folder').forEach((button) => button.addEventListener('click', async () => {
  try {
    applyState(await bridge.chooseWorkspace());
    render();
  } catch (error) {
    notify(error.message, true);
  }
}));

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
  projectFilter = '';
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
  if (open) {
    selectedSiteId = open.dataset.openSite;
    setView('sites');
  }
});

ui.projects.addEventListener('input', (event) => {
  if (event.target.id !== 'project-filter') return;
  projectFilter = event.target.value;
  const position = event.target.selectionStart;
  renderProjects();
  const input = $('#project-filter');
  input.focus();
  input.setSelectionRange(position, position);
});

ui.projects.addEventListener('change', (event) => {
  if (event.target.id !== 'show-folders') return;
  showFolders = event.target.checked;
  renderProjects();
});

ui.sites.addEventListener('click', (event) => {
  const row = event.target.closest('[data-site-id]');
  if (!row) return;
  selectedSiteId = row.dataset.siteId;
  renderSites();
});

ui.detail.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action], [data-restore]');
  if (button) runSiteAction(button.dataset.action || 'restore', button);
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
      const next = await withGitProgress('Connecting the Git remote…', () => bridge.connectGit(site.id, new FormData(form).get('remote')));
      if (!next) return;
      applyState(next);
      notify('Git remote connected.');
      render();
    } else if (form.id === 'commit-form') {
      const status = await withGitProgress('Saving a local Git commit…', () => bridge.commit(site.id, new FormData(form).get('message')));
      if (status === null) return;
      form.reset();
      const output = $('#git-output');
      if (output) output.textContent = status || 'Working tree clean';
      notify('Checkpoint committed locally.');
    }
  } catch (error) {
    notify(error.message, true);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
});

refreshState()
  .then(() => {
    setView(state.sites.length && !state.accounts.length ? 'sites' : 'accounts');
    if (state.migratedFrom) notify('PressDock is now Brain Press. Your accounts, sites, and backups were brought across.');
  })
  .catch((error) => notify(error.message, true));
