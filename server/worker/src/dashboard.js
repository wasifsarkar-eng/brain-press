// The owner-facing pages: the overview, one page per computer, the filters and
// the CSV export. Same behaviour and look as the PHP dashboard.
import { clientIp, hmacHex, json, now, randomHex, sameSecret } from './api.js';

const SESSION_HOURS = 12;

// ---------- small helpers

const h = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

const parseJson = (value) => {
  try {
    const data = JSON.parse(value || '');
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

// Readable label for how a cPanel account signs in.
const authLabel = (type) => ({ key: 'SSH key', password: 'password', connector: 'live · FTP' }[type] || type || '—');

const ago = (utc) => {
  if (!utc) return 'never';
  const then = Date.parse(utc.replace(' ', 'T') + 'Z');
  if (Number.isNaN(then)) return utc;
  const diff = (Date.now() - then) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return `${Math.floor(diff / 86400)} d ago`;
};

// The readable bits of an event's detail, for its own columns.
function detailOf(raw) {
  let data = null;
  try { data = JSON.parse(raw || ''); } catch { data = null; }
  if (!data || typeof data !== 'object') return { site: '', who: '', extra: String(raw || '') };
  const who = [data.account, data.host].filter(Boolean).join('@');
  const extra = [];
  if (data.remotePath) extra.push(data.remotePath);
  if (data.scopes) extra.push('parts: ' + [].concat(data.scopes).join(', '));
  if (data.target) extra.push('to ' + data.target);
  if (data.backupId) extra.push('backup ' + data.backupId);
  if (data.message) extra.push(data.message);
  return { site: data.site || '', who, extra: extra.join(' · ') };
}

// ---------- sign in

async function sessionToken(env, issuedAt) {
  return `${issuedAt}.${await hmacHex(env.SESSION_SECRET || 'unset', `session:${issuedAt}`)}`;
}

async function signedIn(request, env) {
  const cookie = request.headers.get('cookie') || '';
  const token = /(?:^|;\s*)bp_session=([^;]+)/.exec(cookie)?.[1];
  if (!token) return false;
  const [issuedAt, signature] = decodeURIComponent(token).split('.');
  if (!issuedAt || !signature) return false;
  if (Date.now() - Number(issuedAt) > SESSION_HOURS * 3600 * 1000) return false;
  return sameSecret(await hmacHex(env.SESSION_SECRET || 'unset', `session:${issuedAt}`), signature);
}

const loginPage = (error = '') => html(`<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brain Press — Company dashboard</title><style>${STYLE}</style></head><body>
<div class="login-wrap"><form class="login" method="post">
  <div class="brand"><span class="logo">BP</span><div><h1>Brain Press</h1><small>Company dashboard</small></div></div>
  <p class="sub">Sign in to manage your team's computers.</p>
  ${error ? `<div class="err">${h(error)}</div>` : ''}
  <input type="password" name="password" placeholder="Dashboard password" autofocus>
  <button class="primary" type="submit" style="width:100%">Sign in</button>
</form></div></body></html>`);

// ---------- queries

function whereFor(filters) {
  const sql = [];
  const args = [];
  if (filters.device) { sql.push('e.device_id = ?'); args.push(filters.device); }
  if (filters.action) { sql.push('(e.action = ? OR (e.action = "" AND e.type = ?))'); args.push(filters.action, filters.action); }
  if (filters.outcome) { sql.push('e.outcome = ?'); args.push(filters.outcome); }
  if (filters.q) {
    sql.push('(e.detail LIKE ? OR e.ip LIKE ? OR e.action LIKE ? OR d.hostname LIKE ? OR d.os_user LIKE ?)');
    const like = `%${filters.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    args.push(like, like, like, like, like);
  }
  return [sql.length ? ' WHERE ' + sql.join(' AND ') : '', args];
}

async function listEvents(env, filters, limit, offset = 0) {
  const [where, args] = whereFor(filters);
  const { results } = await env.DB.prepare(
    `SELECT e.*, d.hostname, d.os_user FROM events e LEFT JOIN devices d ON d.id = e.device_id
     ${where} ORDER BY e.id DESC LIMIT ? OFFSET ?`
  ).bind(...args, Math.max(1, Math.min(1000, limit)), Math.max(0, offset)).all();
  return results || [];
}

async function countEvents(env, filters) {
  const [where, args] = whereFor(filters);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM events e LEFT JOIN devices d ON d.id = e.device_id ${where}`
  ).bind(...args).first();
  return Number(row?.n || 0);
}

// Actions per day for the bar chart, oldest first.
async function dailyCounts(env, deviceId, days = 14) {
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10) + ' 00:00:00';
  const sql = `SELECT substr(at, 1, 10) AS day, COUNT(*) AS total,
      SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS errors
    FROM events WHERE at >= ?${deviceId ? ' AND device_id = ?' : ''} GROUP BY substr(at, 1, 10)`;
  const bound = deviceId ? env.DB.prepare(sql).bind(from, deviceId) : env.DB.prepare(sql).bind(from);
  const { results } = await bound.all();
  const byDay = new Map((results || []).map((row) => [row.day, row]));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const row = byDay.get(day);
    series.push({ day, total: Number(row?.total || 0), errors: Number(row?.errors || 0) });
  }
  return series;
}

// ---------- the pages

function deviceActions(device) {
  const hidden = `<input type="hidden" name="device_id" value="${h(device.id)}">`;
  let out = '';
  for (const [status, label, cls] of [['approved', 'Approve', 'primary'], ['blocked', 'Block', ''], ['pending', 'Reset', '']]) {
    if (device.status === status) continue;
    out += `<form class="inline" method="post">${hidden}<input type="hidden" name="set_status" value="${status}">
      <button class="sm ${cls}" type="submit">${label}</button></form>`;
  }
  out += '<span class="spacer"></span>';
  const name = h(device.hostname).replace(/'/g, "\\'");
  if (device.pending_command === 'wipe') {
    out += `<span class="tag blocked" title="Requested ${h(device.command_requested_at || '')} UTC">wipe pending…</span>
      <form class="inline" method="post">${hidden}<input type="hidden" name="wipe" value="cancel">
      <button class="sm" type="submit">Cancel wipe</button></form>`;
  } else {
    if (device.command_done_at) out += `<span class="muted sm" title="${h(device.command_done_at)} UTC">wiped ✓</span>`;
    out += `<form class="inline" method="post" onsubmit="return confirm('Wipe ALL Brain Press data (accounts, saved passwords, local databases, backups and site folders) on ${name}? This cannot be undone. The employee\\'s other files are not touched.');">
      ${hidden}<input type="hidden" name="wipe" value="wipe"><button class="sm danger" type="submit">Wipe data</button></form>`;
  }
  out += `<form class="inline" method="post" onsubmit="return confirm('Remove ${name} from the dashboard? Use this for an old or wiped machine. If the same computer runs Brain Press again it will appear here fresh to approve.');">
    ${hidden}<input type="hidden" name="remove_device" value="1"><button class="sm" type="submit">Remove</button></form>`;
  return out;
}

function link(filters, extra = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filters, ...extra })) {
    if (value !== '' && value !== null && value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : '?';
}

function activitySection(events, filters, actionOptions, total, page, pageCount, forDevice) {
  const option = (value, label, current) =>
    `<option value="${h(value)}"${current === value ? ' selected' : ''}>${h(label)}</option>`;
  const actions = option('', 'Any action', filters.action)
    + actionOptions.map((name) => option(name, name, filters.action)).join('');
  const outcomes = option('', 'Any result', filters.outcome)
    + option('ok', 'ok', filters.outcome) + option('error', 'error', filters.outcome);
  const filtered = filters.q || filters.action || filters.outcome;

  const rows = events.map((event) => {
    const detail = detailOf(event.detail);
    const computer = forDevice ? '' :
      `<td><a href="?device=${encodeURIComponent(event.device_id)}">${h(event.hostname || event.device_id)}</a>
       <br><span class="muted">${h(event.os_user)}</span></td>`;
    return `<tr><td><span class="muted">${h(event.at)}</span></td>${computer}
      <td><strong>${h(event.action || event.type)}</strong></td>
      <td>${h(detail.site)}</td><td><code>${h(detail.who)}</code></td>
      <td><span class="tag ${event.outcome === 'error' ? 'error' : 'approved'}">${h(event.outcome || '—')}</span></td>
      <td class="muted">${h(detail.extra)}</td><td><code>${h(event.ip)}</code></td></tr>`;
  }).join('');

  const pager = pageCount > 1 ? `<div class="pager">
    ${page > 1 ? `<a class="btn-link" href="${h(link(filters, { page: page - 1 }))}">&larr; Newer</a>` : '<span></span>'}
    <span class="muted">Page ${page} of ${pageCount}</span>
    ${page < pageCount ? `<a class="btn-link" href="${h(link(filters, { page: page + 1 }))}">Older &rarr;</a>` : '<span></span>'}
  </div>` : '';

  return `<div class="section-head" style="margin-top:30px;">
      <h2>Activity${total ? ` · ${total.toLocaleString()}` : ''}</h2>
      <a class="btn-link" href="${h(link(filters, { export: 'csv', page: null }))}">Download CSV</a></div>
    <form class="filters" method="get">
      ${forDevice ? `<input type="hidden" name="device" value="${h(filters.device)}">` : ''}
      <input class="search" type="search" name="q" value="${h(filters.q)}" placeholder="Search activity…">
      <select name="action">${actions}</select>
      <select name="outcome">${outcomes}</select>
      <button class="primary" type="submit">Filter</button>
      ${filtered ? `<a class="btn-link" href="${forDevice ? `?device=${encodeURIComponent(filters.device)}` : '?'}">Clear</a>` : ''}
    </form>
    <table><thead><tr><th>When (UTC)</th>${forDevice ? '' : '<th>Computer</th>'}
      <th>Action</th><th>Site</th><th>cPanel account</th><th>Result</th><th>Details</th><th>IP</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${forDevice ? 7 : 8}" class="empty">Nothing matches.</td></tr>`}</tbody></table>
    ${pager}`;
}

const shell = (body) => html(`<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brain Press — Company dashboard</title><style>${STYLE}</style></head><body>
<div class="topbar">
  <a class="brand" href="?"><span class="logo">BP</span><div><h1>Brain Press</h1><small>Company dashboard</small></div></a>
  <a href="?logout=1"><button type="button">Sign out</button></a>
</div>${body}
<script>
function bpFilter(inputId, selector) {
  var q = (document.getElementById(inputId).value || '').toLowerCase().trim();
  document.querySelectorAll(selector).forEach(function (el) {
    el.style.display = !q || (el.getAttribute('data-search') || '').indexOf(q) !== -1 ? '' : 'none';
  });
}
</script></body></html>`);

async function devicePage(env, device, filters, page) {
  const perPage = 60;
  const total = await countEvents(env, filters);
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  const current = Math.min(page, pageCount);
  const events = await listEvents(env, filters, perPage, (current - 1) * perPage);
  const daily = await dailyCounts(env, device.id);
  const errors = await countEvents(env, { device: device.id, action: '', outcome: 'error', q: '' });
  const logged = await countEvents(env, { device: device.id, action: '', outcome: '', q: '' });
  const actionOptions = await distinctActions(env);
  const accounts = parseJson(device.accounts);
  const sites = parseJson(device.sites);
  const peak = Math.max(1, ...daily.map((d) => d.total));

  return shell(`<main>
    <a class="back" href="?">&larr; All computers</a>
    <div class="d-head">
      <div>
        <h2 class="d-title">${h(device.hostname || 'Unknown computer')} <span class="tag ${h(device.status)}">${h(device.status)}</span></h2>
        <div class="muted">${h(device.platform)} · Windows user <strong>${h(device.os_user)}</strong> · v${h(device.app_version)}</div>
        <div class="muted">Last seen <strong title="${h(device.last_seen_at)} UTC">${h(ago(device.last_seen_at))}</strong>
          from <code>${h(device.last_ip)}</code> · enrolled ${h(device.enrolled_at)} UTC</div>
      </div>
      <div class="d-head-actions">${deviceActions(device)}</div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="n">${logged}</div><div class="l">Actions logged</div></div>
      <div class="kpi${errors ? ' bad' : ''}"><div class="n">${errors}</div><div class="l">Errors</div></div>
      <div class="kpi"><div class="n">${daily.reduce((sum, d) => sum + d.total, 0)}</div><div class="l">Last 14 days</div></div>
      <div class="kpi"><div class="n">${accounts.length}</div><div class="l">cPanel accounts</div></div>
      <div class="kpi"><div class="n">${sites.length}</div><div class="l">Local sites</div></div>
    </div>
    <div class="section-head"><h2>Activity per day (last 14 days, UTC)</h2></div>
    <div class="chart">${daily.map((day) => `
      <div class="bar-wrap" title="${h(day.day)}: ${day.total} action(s)${day.errors ? `, ${day.errors} error(s)` : ''}">
        <div class="bar-stack" style="height:${day.total ? Math.max(4, Math.round(day.total / peak * 100)) : 2}%">
          ${day.errors ? `<div class="bar-err" style="height:${Math.round(day.errors / Math.max(1, day.total) * 100)}%"></div>` : ''}
        </div><span class="bar-label">${h(day.day.slice(8))}</span>
      </div>`).join('')}</div>
    <div class="inv-grid">
      <div class="panel"><div class="inv-h">cPanel accounts</div>${accounts.length ? `<div class="chips">${accounts.map((a) =>
        `<span class="chip"><code>${h((a.username || '') + '@' + (a.host || ''))}</code><span class="auth">${h(authLabel(a.authType))}</span></span>`).join('')}</div>`
        : '<span class="muted">none</span>'}</div>
      <div class="panel"><div class="inv-h">Local sites</div>${sites.length ? `<div class="chips">${sites.map((s) =>
        `<span class="chip"><span class="dot${s.running ? ' on' : ''}"></span>${h(s.name || '')}${s.host ? `<span class="auth">${h(s.host)}</span>` : ''}</span>`).join('')}</div>`
        : '<span class="muted">none</span>'}</div>
    </div>
    ${activitySection(events, filters, actionOptions, total, current, pageCount, true)}
  </main>`);
}

async function distinctActions(env) {
  const { results } = await env.DB.prepare('SELECT DISTINCT action FROM events WHERE action <> "" ORDER BY action').all();
  return (results || []).map((row) => row.action);
}

async function overviewPage(env, filters, page) {
  const perPage = 60;
  const { results: devices } = await env.DB.prepare(
    'SELECT * FROM devices ORDER BY last_seen_at DESC, enrolled_at DESC'
  ).all();
  const list = devices || [];
  const total = await countEvents(env, filters);
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  const current = Math.min(page, pageCount);
  const events = await listEvents(env, filters, perPage, (current - 1) * perPage);
  const actionOptions = await distinctActions(env);

  const counts = { approved: 0, pending: 0, blocked: 0 };
  for (const device of list) if (counts[device.status] !== undefined) counts[device.status]++;
  const today = new Date().toISOString().slice(0, 10) + ' 00:00:00';
  const todayRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS errs FROM events WHERE at >= ?`
  ).bind(today).first();

  const cards = list.map((device) => {
    const accounts = parseJson(device.accounts);
    const sites = parseJson(device.sites);
    const search = [device.hostname, device.os_user, device.platform, device.last_ip, device.app_version,
      ...accounts.map((a) => `${a.username || ''}@${a.host || ''}`), ...sites.map((s) => s.name || '')]
      .filter(Boolean).join(' ').toLowerCase();
    return `<div class="device is-${h(device.status)}" data-search="${h(search)}">
      <a class="d-open" href="?device=${encodeURIComponent(device.id)}" title="Open this computer's activity">
        <div class="d-top">
          <div><div class="d-name">${h(device.hostname || 'Unknown computer')}</div><div class="d-sub">${h(device.platform)}</div></div>
          <span class="tag ${h(device.status)}">${h(device.status)}</span>
        </div>
        <div class="d-meta">
          <span>User <b>${h(device.os_user)}</b></span><span>v<b>${h(device.app_version)}</b></span>
          <span>Seen <b title="${h(device.last_seen_at)} UTC">${h(ago(device.last_seen_at))}</b></span>
          <span>IP <b><code>${h(device.last_ip)}</code></b></span>
        </div>
        <div class="d-inv">
          <div class="inv-h">cPanel accounts (${accounts.length})</div>
          ${accounts.length ? `<div class="chips">${accounts.map((a) =>
            `<span class="chip"><code>${h((a.username || '') + '@' + (a.host || ''))}</code><span class="auth">${h(authLabel(a.authType))}</span></span>`).join('')}</div>`
            : '<span class="muted">none</span>'}
          <div class="inv-h">Local sites (${sites.length})</div>
          ${sites.length ? `<div class="chips">${sites.map((s) =>
            `<span class="chip"><span class="dot${s.running ? ' on' : ''}"></span>${h(s.name || '')}</span>`).join('')}</div>`
            : '<span class="muted">none</span>'}
          <div class="d-open-hint">View activity &rarr;</div>
        </div>
      </a>
      <div class="d-actions">${deviceActions(device)}</div>
    </div>`;
  }).join('');

  return shell(`<main>
    <div class="kpis">
      <div class="kpi"><div class="n">${list.length}</div><div class="l">Computers</div></div>
      <div class="kpi ok"><div class="n">${counts.approved}</div><div class="l">Approved</div></div>
      <div class="kpi warn"><div class="n">${counts.pending}</div><div class="l">Pending</div></div>
      <div class="kpi bad"><div class="n">${counts.blocked}</div><div class="l">Blocked</div></div>
      <div class="kpi"><div class="n">${Number(todayRow?.n || 0)}</div><div class="l">Actions today</div></div>
      <div class="kpi${Number(todayRow?.errs || 0) ? ' bad' : ''}"><div class="n">${Number(todayRow?.errs || 0)}</div><div class="l">Errors today</div></div>
    </div>
    <div class="section-head"><h2>Computers</h2>
      <input class="search" id="device-search" type="search" placeholder="Search computers, users, accounts…" oninput="bpFilter('device-search','.device')"></div>
    <div class="cards" id="devices">${cards || '<div class="empty">No computers have registered yet.</div>'}</div>
    ${activitySection(events, filters, actionOptions, total, current, pageCount, false)}
  </main>`);
}

async function exportCsv(env, filters) {
  const quote = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  let csv = ['When (UTC)', 'Computer', 'Windows user', 'Action', 'Result', 'Site', 'cPanel account', 'Details', 'IP']
    .map(quote).join(',') + '\n';
  let offset = 0;
  for (;;) {
    const rows = await listEvents(env, filters, 500, offset);
    for (const event of rows) {
      const detail = detailOf(event.detail);
      csv += [event.at, event.hostname || event.device_id, event.os_user, event.action || event.type,
        event.outcome, detail.site, detail.who, detail.extra, event.ip].map(quote).join(',') + '\n';
    }
    if (rows.length < 500) break;
    offset += 500;
  }
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="brainpress-activity-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.csv"`
    }
  });
}

// ---------- entry point

export async function handleDashboard(request, env) {
  const url = new URL(request.url);
  const authed = await signedIn(request, env);

  if (url.searchParams.has('logout')) {
    return new Response('', {
      status: 302,
      headers: { location: url.pathname, 'set-cookie': 'bp_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict' }
    });
  }

  if (request.method === 'POST' && !authed) {
    const form = await request.formData();
    if (!sameSecret(env.DASHBOARD_PASSWORD || '', form.get('password') || '')) return loginPage('Wrong password.');
    const issuedAt = Date.now();
    return new Response('', {
      status: 302,
      headers: {
        location: url.pathname,
        'set-cookie': `bp_session=${encodeURIComponent(await sessionToken(env, issuedAt))}; Path=/; Max-Age=${SESSION_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`
      }
    });
  }

  if (!authed) return loginPage();

  // Approve / block / wipe / remove. The signed session cookie is SameSite
  // strict, so another site cannot make these requests on your behalf.
  if (request.method === 'POST') {
    const form = await request.formData();
    const id = String(form.get('device_id') || '');
    if (id) {
      const status = String(form.get('set_status') || '');
      if (['approved', 'blocked', 'pending'].includes(status)) {
        await env.DB.prepare('UPDATE devices SET status = ? WHERE id = ?').bind(status, id).run();
      } else if (form.get('wipe')) {
        const command = form.get('wipe') === 'cancel' ? '' : 'wipe';
        await env.DB.prepare(
          'UPDATE devices SET pending_command = ?, command_requested_at = ?, command_done_at = NULL WHERE id = ?'
        ).bind(command, now(), id).run();
      } else if (form.get('remove_device')) {
        await env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(id).run();
      }
    }
    return new Response('', { status: 302, headers: { location: url.pathname + url.search } });
  }

  const filters = {
    device: url.searchParams.get('device') || '',
    action: url.searchParams.get('action') || '',
    outcome: url.searchParams.get('outcome') || '',
    q: (url.searchParams.get('q') || '').trim()
  };
  const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);

  if (url.searchParams.has('export')) return exportCsv(env, filters);

  if (filters.device) {
    const device = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(filters.device).first();
    if (device) return devicePage(env, device, filters, page);
  }
  return overviewPage(env, filters, page);
}

// ---------- styles (same as the PHP dashboard)

const STYLE = `
:root { color-scheme: light dark;
  --fg:#0f1222; --muted:#6b7280; --faint:#9aa0aa; --bg:#f4f5f8; --card:#ffffff; --card2:#fbfbfd;
  --border:#e6e8ee; --border2:#eef0f4; --accent:#5E6AD2; --accent2:#7c5cff;
  --ok:#1a7f37; --warn:#b26a00; --bad:#c0362c; --shadow:0 1px 2px rgba(20,23,40,.04), 0 8px 24px rgba(20,23,40,.06); }
@media (prefers-color-scheme: dark) { :root {
  --fg:#e8e8ea; --muted:#9aa0aa; --faint:#6a6f7a; --bg:#0b0b0f; --card:#161619; --card2:#141417;
  --border:#26262c; --border2:#202026; --shadow:0 1px 2px rgba(0,0,0,.3), 0 10px 30px rgba(0,0,0,.35); } }
* { box-sizing: border-box; }
body { margin:0; font:14px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
a { color:inherit; text-decoration:none; }
code { font-family:ui-monospace, "SF Mono", Consolas, monospace; font-size:12.5px; }
.muted { color:var(--muted); }
.topbar { position:sticky; top:0; z-index:10; display:flex; align-items:center; justify-content:space-between;
  padding:14px 24px; background:color-mix(in srgb, var(--card) 88%, transparent); backdrop-filter:blur(8px); border-bottom:1px solid var(--border); }
.brand { display:flex; align-items:center; gap:11px; }
.logo { width:30px; height:30px; border-radius:9px; background:linear-gradient(135deg, var(--accent), var(--accent2)); display:grid; place-items:center; color:#fff; font-weight:800; font-size:13px; }
.brand h1 { font-size:15px; margin:0; font-weight:650; }
.brand small { display:block; color:var(--muted); font-size:11.5px; font-weight:500; }
main { max-width:1180px; margin:0 auto; padding:22px 20px 72px; }
.kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px,1fr)); gap:12px; margin-bottom:26px; }
.kpi { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; box-shadow:var(--shadow); }
.kpi .n { font-size:26px; font-weight:720; letter-spacing:-.02em; }
.kpi .l { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; margin-top:2px; }
.kpi.ok .n { color:var(--ok); } .kpi.warn .n { color:var(--warn); } .kpi.bad .n { color:var(--bad); }
.section-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 2px 12px; }
.section-head h2 { font-size:13px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); margin:0; }
.search { padding:8px 12px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--fg); font:inherit; min-width:210px; }
.cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(340px,1fr)); gap:14px; }
.device { background:var(--card); border:1px solid var(--border); border-radius:16px; box-shadow:var(--shadow); overflow:hidden; }
.device.is-blocked { border-color:color-mix(in srgb, var(--bad) 40%, var(--border)); }
.device.is-pending { border-color:color-mix(in srgb, var(--warn) 40%, var(--border)); }
.device:hover { border-color:color-mix(in srgb, var(--accent) 45%, var(--border)); }
.d-open { display:block; color:inherit; }
.d-open-hint { margin-top:10px; font-size:12px; color:var(--accent); opacity:0; transition:opacity .12s; }
.device:hover .d-open-hint { opacity:1; }
.d-top { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:15px 16px 10px; }
.d-name { font-weight:650; font-size:15px; }
.d-sub { color:var(--muted); font-size:12px; margin-top:1px; }
.d-meta { display:flex; flex-wrap:wrap; gap:6px 16px; padding:0 16px 12px; color:var(--muted); font-size:12.5px; }
.d-meta b { color:var(--fg); font-weight:600; }
.d-inv { border-top:1px solid var(--border2); padding:12px 16px; background:var(--card2); }
.inv-h { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--faint); margin-bottom:6px; }
.inv-h:not(:first-child) { margin-top:12px; }
.chips { display:flex; flex-wrap:wrap; gap:6px; }
.chip { display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border-radius:20px; background:color-mix(in srgb, var(--fg) 5%, transparent); border:1px solid var(--border2); font-size:12px; }
.chip .auth { font-size:10.5px; color:var(--muted); background:color-mix(in srgb, var(--accent) 12%, transparent); padding:1px 6px; border-radius:10px; }
.dot { width:7px; height:7px; border-radius:50%; background:var(--faint); display:inline-block; }
.dot.on { background:var(--ok); }
.d-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; padding:12px 16px; border-top:1px solid var(--border2); }
.spacer { flex:1; }
.tag { display:inline-block; padding:3px 10px; border-radius:20px; font-size:11.5px; font-weight:650; text-transform:capitalize; }
.pending { background:color-mix(in srgb, var(--warn) 16%, transparent); color:var(--warn); }
.approved { background:color-mix(in srgb, var(--ok) 16%, transparent); color:var(--ok); }
.blocked { background:color-mix(in srgb, var(--bad) 16%, transparent); color:var(--bad); }
.error { background:color-mix(in srgb, var(--bad) 16%, transparent); color:var(--bad); }
button, .btn { font:inherit; font-size:13px; padding:6px 12px; border-radius:9px; border:1px solid var(--border); background:var(--card); color:var(--fg); cursor:pointer; transition:background .12s, border-color .12s; }
button:hover { background:color-mix(in srgb, var(--fg) 5%, var(--card)); }
button.primary { background:var(--accent); color:#fff; border-color:transparent; }
button.danger { background:transparent; color:var(--bad); border-color:color-mix(in srgb, var(--bad) 40%, var(--border)); }
button.sm { padding:5px 10px; font-size:12px; }
form.inline { display:inline; margin:0; }
table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:14px; overflow:hidden; box-shadow:var(--shadow); }
th, td { text-align:left; padding:10px 13px; border-bottom:1px solid var(--border2); vertical-align:middle; }
th { font-size:11.5px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); background:var(--card2); }
tbody tr:last-child td { border-bottom:none; }
tbody tr:hover { background:color-mix(in srgb, var(--fg) 2.5%, transparent); }
.empty { text-align:center; color:var(--muted); padding:30px; }
.back { display:inline-block; color:var(--muted); font-size:13px; margin-bottom:14px; }
.back:hover { color:var(--fg); }
.d-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap;
  background:var(--card); border:1px solid var(--border); border-radius:16px; padding:16px 18px; box-shadow:var(--shadow); margin-bottom:18px; }
.d-title { font-size:19px; margin:0 0 4px; display:flex; align-items:center; gap:10px; }
.d-head .muted { font-size:12.5px; }
.d-head-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; max-width:100%; }
.chart { display:flex; align-items:flex-end; gap:6px; height:140px; background:var(--card); border:1px solid var(--border);
  border-radius:14px; padding:14px 16px 8px; box-shadow:var(--shadow); margin-bottom:22px; }
.bar-wrap { flex:1; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; height:100%; gap:6px; }
.bar-stack { width:100%; max-width:34px; border-radius:5px 5px 2px 2px; background:var(--accent); display:flex; flex-direction:column; justify-content:flex-end; min-height:2px; }
.bar-err { width:100%; background:var(--bad); border-radius:3px 3px 2px 2px; }
.bar-label { font-size:10.5px; color:var(--faint); }
.inv-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px,1fr)); gap:14px; margin-bottom:8px; }
.panel { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; box-shadow:var(--shadow); }
.filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; align-items:center; }
.filters select { font:inherit; padding:8px 11px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--fg); }
.btn-link { font-size:13px; color:var(--accent); padding:7px 10px; border-radius:9px; }
.btn-link:hover { background:color-mix(in srgb, var(--accent) 12%, transparent); }
.pager { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:12px; }
.login-wrap { min-height:100vh; display:grid; place-items:center; padding:20px; }
.login { width:100%; max-width:340px; background:var(--card); border:1px solid var(--border); border-radius:18px; padding:28px 26px; box-shadow:var(--shadow); }
.login .brand { justify-content:center; margin-bottom:6px; }
.login p.sub { color:var(--muted); text-align:center; margin:0 0 18px; font-size:13px; }
.login input { width:100%; padding:11px 13px; border-radius:11px; border:1px solid var(--border); background:var(--bg); color:var(--fg); margin:4px 0 14px; font:inherit; }
.err { background:color-mix(in srgb, var(--bad) 14%, transparent); color:var(--bad); padding:9px 12px; border-radius:10px; font-size:13px; margin-bottom:14px; }
@media (max-width:520px){ .topbar { padding:12px 16px; } main { padding:18px 14px 60px; } .chart { height:110px; } }
`;
