const bridge = window.pressdock;
const ui = {
  sites: document.querySelector('#sites-list'),
  detail: document.querySelector('#site-detail'),
  empty: document.querySelector('#empty-state'),
  dialog: document.querySelector('#create-dialog'),
  form: document.querySelector('#create-form'),
  name: document.querySelector('#site-name'),
  toast: document.querySelector('#toast'),
  connectionDialog: document.querySelector('#connection-dialog'),
  connectionForm: document.querySelector('#connection-form'),
  connectionCount: document.querySelector('#connection-count')
};
let state = { workspacePath: '', sites: [], connections: [] };
let selectedId = null;
let toastTimer;
let gitBusyMessage = '';
let siteBusy = false;
const SITE_ACTIONS = new Set(['start', 'stop', 'restart']);

function siteUrl(site) {
  return `http://localhost:${site.port}`;
}

function updateSiteActivity() {
  ui.detail.querySelectorAll('[data-action="start"], [data-action="stop"], [data-action="restart"]')
    .forEach((control) => { control.disabled = siteBusy; });
}

function updateGitActivity() {
  const activity = document.querySelector('#git-activity');
  if (!activity) return;
  activity.hidden = !gitBusyMessage;
  activity.querySelector('.git-activity-label').textContent = gitBusyMessage;
  ui.detail.querySelectorAll('[data-git-action], #git-form input, #git-form button, #commit-form input, #commit-form button')
    .forEach((control) => { control.disabled = Boolean(gitBusyMessage); });
}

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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function notify(message, isError = false) {
  clearTimeout(toastTimer);
  ui.toast.textContent = message;
  ui.toast.classList.toggle('is-error', isError);
  ui.toast.classList.add('is-visible');
  toastTimer = setTimeout(() => ui.toast.classList.remove('is-visible'), 3000);
}

function selectedSite() {
  return state.sites.find((site) => site.id === selectedId);
}

function render() {
  const sites = state.sites || [];
  const connections = Array.isArray(state.connections) ? state.connections : [];
  document.querySelector('#sidebar-count').textContent = sites.length;
  document.querySelector('#heading-count').textContent = String(sites.length).padStart(2, '0');
  document.querySelector('#total-sites').textContent = sites.length;
  document.querySelector('#running-sites').textContent = sites.filter((site) => site.running).length;
  document.querySelector('#git-sites').textContent = sites.filter((site) => site.gitRepository).length;
  document.querySelector('#workspace-path').textContent = state.workspacePath || 'Choose a local folder';
  document.querySelector('#dialog-workspace').textContent = state.workspacePath || 'your local workspace';
  if (ui.connectionCount) {
    ui.connectionCount.textContent = `${connections.length} configured`;
  }
  const runtimeLabel = document.querySelector('#runtime-label');
  if (runtimeLabel) runtimeLabel.textContent = state.runtime?.php?.valid ? `PHP ${state.runtime.php.version} ready` : 'Runtime needs setup';
  ui.empty.hidden = sites.length > 0;
  ui.sites.innerHTML = sites.map((site) => `
    <button class="site-row${site.id === selectedId ? ' is-selected' : ''}" data-site-id="${escapeHtml(site.id)}" type="button" aria-label="Select ${escapeHtml(site.name)}">
      <span class="site-name-wrap"><span class="site-tile">W</span><span><span class="site-name">${escapeHtml(site.name)}</span><span class="site-path">${escapeHtml(site.slug)}</span></span></span>
      <span class="status-pill${site.running ? ' running' : ''}">${site.running ? 'Running' : 'Stopped'}</span>
      <span class="git-state${site.gitConnected ? ' connected' : ' local'}">${site.gitConnected ? 'Remote connected' : site.gitRepository ? 'Local only' : 'No Git'}</span>
      <span class="last-opened">${new Date(site.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span><span class="row-more" aria-hidden="true">···</span>
    </button>`).join('');
  renderDetail();
}

function renderDetail() {
  const site = selectedSite();
  if (!site) {
    ui.detail.innerHTML = '<div class="detail-empty"><span class="detail-empty-mark" aria-hidden="true">↗</span><h3>A little room to focus.</h3><p>Select a site to manage its local environment and Git repository.</p></div>';
    return;
  }
  ui.detail.innerHTML = `
    <div class="detail-head"><div class="detail-title"><span class="site-tile">W</span><div><h3>${escapeHtml(site.name)}</h3><small>${site.running ? 'Local site is running' : 'Local site is stopped'}</small></div></div><div class="detail-actions"><button class="small-icon-button" data-action="folder" title="Open site folder" aria-label="Open site folder">▱</button><button class="small-icon-button" data-action="${site.running ? 'stop' : 'start'}" title="${site.running ? 'Stop site' : 'Start site'}" aria-label="${site.running ? 'Stop site' : 'Start site'}">${site.running ? '■' : '▶'}</button><button class="small-icon-button" data-action="restart" title="Restart site" aria-label="Restart site">↻</button></div></div>
    <div class="site-url"><span>LOCAL URL</span><span>${escapeHtml(siteUrl(site).replace(/^https?:\/\//, ''))}</span><button data-action="open-url" type="button">Open ↗</button></div>
    <div class="detail-meta"><span>WordPress / PHP</span><strong>${escapeHtml(site.wordpressVersion || 'Latest')} / ${escapeHtml(site.phpVersion || 'Bundled')}</strong></div>
    <div class="detail-section"><div class="detail-section-title"><strong>Git repository</strong><span>${site.gitConnected ? 'CONNECTED' : 'LOCAL'}</span></div><form class="git-form" id="git-form"><input name="remote" type="text" inputmode="url" placeholder="HTTPS, ssh://, or git@host:path" aria-label="Git remote URL" /><button type="submit">Connect</button></form><div class="git-activity" id="git-activity" role="status" aria-live="polite"${gitBusyMessage ? '' : ' hidden'}><span class="git-activity-track" role="progressbar" aria-label="Git operation in progress"><span></span></span><span class="git-activity-label">${escapeHtml(gitBusyMessage)}</span></div><pre class="git-output" id="git-output">Select refresh to load Git status.</pre><div class="git-sync-actions"><button class="text-button" data-git-action data-action="git-status" type="button">↻ Status</button><button class="text-button" data-git-action data-action="git-pull" type="button">↓ Pull</button><button class="text-button" data-git-action data-action="git-push" type="button">↑ Push</button></div></div>
    <div class="detail-section"><div class="detail-section-title"><strong>Save a checkpoint</strong><span>LOCAL COMMIT</span></div><form class="commit-form" id="commit-form"><input name="message" maxlength="120" placeholder="Describe your changes" aria-label="Commit message" /><button type="submit">Commit</button></form></div>
    <div class="detail-meta"><span>Project folder</span><strong title="${escapeHtml(site.folderPath)}">${escapeHtml(site.slug)}</strong></div>`;
  updateGitActivity();
  updateSiteActivity();
  loadGitStatus(site.id);
}

async function loadGitStatus(siteId) {
  const output = document.querySelector('#git-output');
  if (!output) return;
  try {
    const result = await withGitProgress('Checking Git status…', async () => {
      output.textContent = 'Checking branch and working tree…';
      return bridge.gitStatus(siteId);
    });
    if (result === null) return;
    if (document.querySelector('#git-output') === output) output.textContent = result || 'Working tree clean';
  } catch (error) {
    if (document.querySelector('#git-output') === output) output.textContent = error.message;
  }
}

async function runGitSync(action, site) {
  const label = action === 'git-push' ? 'Pushing commits to remote…' : 'Pulling changes from remote…';
  const output = document.querySelector('#git-output');
  const result = await withGitProgress(label, async () => {
    if (output) output.textContent = action === 'git-push' ? 'Sending commits…' : 'Fetching and checking for a fast-forward update…';
    return action === 'git-push' ? bridge.push(site.id) : bridge.pull(site.id);
  });
  if (result === null) return;
  if (output && document.querySelector('#git-output') === output) output.textContent = result || 'Working tree clean';
  notify(action === 'git-push' ? 'Changes pushed to the Git remote.' : 'Changes pulled from the Git remote.');
}

async function refreshState() {
  state = await bridge.getState();
  if (!state.sites.some((site) => site.id === selectedId)) selectedId = state.sites[0]?.id || null;
  render();
}

async function runAction(action) {
  const site = selectedSite();
  if (!site) return;
  const lifecycle = SITE_ACTIONS.has(action);
  if (lifecycle && siteBusy) return;
  if (lifecycle) {
    siteBusy = true;
    updateSiteActivity();
  }
  try {
    if (action === 'start') {
      notify('Starting the local WordPress environment…');
      state = await bridge.startSite(site.id);
      notify(`${site.name} is running at ${siteUrl(site)}`);
    } else if (action === 'stop') {
      state = await bridge.stopSite(site.id);
      notify(`${site.name} has stopped.`);
    } else if (action === 'restart') {
      notify('Restarting the local WordPress environment…');
      state = await bridge.restartSite(site.id);
      notify(`${site.name} restarted.`);
    } else if (action === 'folder') {
      await bridge.openFolder(site.id);
    } else if (action === 'open-url') {
      await bridge.openUrl(site.id);
    } else if (action === 'git-status') {
      await loadGitStatus(site.id);
      return;
    } else if (action === 'git-push' || action === 'git-pull') {
      await runGitSync(action, site);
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

function openCreateDialog() {
  ui.dialog.showModal();
  ui.name.focus();
}

function openConnectionDialog() {
  ui.connectionDialog.showModal();
  ui.connectionForm.querySelector('[name="name"]').focus();
}

document.querySelector('#new-site').addEventListener('click', openCreateDialog);
document.querySelector('#empty-new-site').addEventListener('click', openCreateDialog);
document.querySelector('#cancel-create').addEventListener('click', () => ui.dialog.close());
document.querySelector('.dialog-close').addEventListener('click', () => ui.dialog.close());
document.querySelector('#connections-menu').addEventListener('click', openConnectionDialog);
document.querySelector('#add-connection').addEventListener('click', openConnectionDialog);
document.querySelector('#cancel-connection').addEventListener('click', () => ui.connectionDialog.close());
document.querySelector('.connection-close').addEventListener('click', () => ui.connectionDialog.close());
ui.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitButton = ui.form.querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    const nextState = await bridge.createSite(ui.name.value);
    selectedId = nextState.createdSiteId;
    state = nextState;
    ui.form.reset();
    ui.dialog.close();
    render();
    notify('Site created. Start it when you are ready.');
  } catch (error) {
    notify(error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

ui.connectionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const formData = new FormData(ui.connectionForm);
  const payload = Object.fromEntries(formData.entries());
  const submitButton = ui.connectionForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    const nextState = await bridge.saveConnection(payload);
    state = nextState;
    ui.connectionForm.reset();
    ui.connectionDialog.close();
    render();
    notify(`Connection saved for ${payload.name || 'staging-main'}.`);
  } catch (error) {
    notify(error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelectorAll('#choose-workspace, #change-folder').forEach((button) => button.addEventListener('click', async () => {
  try { state = await bridge.chooseWorkspace(); render(); }
  catch (error) { notify(error.message, true); }
}));

document.querySelector('#refresh-sites').addEventListener('click', async () => {
  try { await refreshState(); notify('Workspace refreshed.'); }
  catch (error) { notify(error.message, true); }
});

ui.sites.addEventListener('click', (event) => {
  const row = event.target.closest('[data-site-id]');
  if (!row) return;
  selectedId = row.dataset.siteId;
  render();
});

ui.detail.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (button) runAction(button.dataset.action);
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
      state = await withGitProgress('Connecting the Git remote…', () => bridge.connectGit(site.id, new FormData(form).get('remote')));
      if (!state) return;
      notify('Git remote connected.');
      render();
    } else if (form.id === 'commit-form') {
      const status = await withGitProgress('Saving a local Git commit…', () => bridge.commit(site.id, new FormData(form).get('message')));
      if (status === null) return;
      form.reset();
      const output = document.querySelector('#git-output');
      if (output) output.textContent = status || 'Working tree clean';
      notify('Checkpoint committed locally.');
    }
  } catch (error) {
    notify(error.message, true);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
});

refreshState().catch((error) => notify(error.message, true));