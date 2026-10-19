// Company control plane.
//
// Every Brain Press install registers once with the owner's dashboard and must
// be approved before it may use a cPanel account. Each cPanel action is logged
// to the dashboard with who ran it, when, from which computer, and from which
// public IP. A heartbeat reports which machines are alive and where they are.
//
// This is transparent device management for company-owned software acting on
// company cPanel servers, not covert monitoring: the app shows that it is
// managed, and it only records its own cPanel actions.
//
// With no control URL configured (development builds), the whole plane is off
// and the app behaves exactly as before.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEVICE_SECRET_KEY = 'control-device-secret';
// A cPanel action needs an approval the server confirmed this recently, so a
// blocked machine cannot keep working simply by staying offline.
const APPROVAL_FRESH_MS = 15 * 60 * 1000;
// Heartbeat often, so an idle computer picks up an approve/block/wipe within a
// minute; an active one re-checks on its very next cPanel action anyway.
const HEARTBEAT_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
// A heartbeat runs before every cPanel action, so it gives up quickly: an
// unreachable dashboard must not make each action sit and wait.
const HEARTBEAT_TIMEOUT_MS = 5000;
// A confirmation this recent is reused instead of asking again, so a burst of
// actions costs one round trip rather than one each.
const RECHECK_AFTER_MS = 5000;
const MAX_QUEUED_EVENTS = 5000;

function normalizeControlUrl(rawUrl) {
  const text = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`The company control URL "${text}" is not a valid address.`);
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
    throw new Error('The company control URL must start with https://.');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

// control.config.json sits next to the app; env vars override it for development.
function loadControlConfig(appPath, env = process.env) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(appPath, 'control.config.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`control.config.json could not be read: ${error.message}`);
  }
  // Spare addresses for the same dashboard, tried in turn when the first cannot
  // be reached (a blocked IP, a host outage, a network that filters the domain).
  const extra = env.BRAINPRESS_CONTROL_FALLBACK_URLS
    ? String(env.BRAINPRESS_CONTROL_FALLBACK_URLS).split(',')
    : (Array.isArray(file.fallbackUrls) ? file.fallbackUrls : []);
  return {
    url: normalizeControlUrl(env.BRAINPRESS_CONTROL_URL ?? file.url ?? ''),
    fallbackUrls: extra.map((entry) => normalizeControlUrl(entry)).filter(Boolean),
    enrollmentKey: String(env.BRAINPRESS_CONTROL_KEY ?? file.enrollmentKey ?? ''),
    // An explicit proxy, for a network that needs one but has not set it in
    // Windows. Empty means "use whatever Windows is set to use".
    proxy: String(env.BRAINPRESS_CONTROL_PROXY ?? file.proxy ?? '').trim(),
    // How long an approved computer may keep working while the dashboard is
    // unreachable (default 15 minutes). Longer is more forgiving of outages;
    // shorter makes a block harder to dodge by going offline.
    offlineGraceMinutes: Number(file.offlineGraceMinutes) > 0 ? Number(file.offlineGraceMinutes) : undefined
  };
}

// Turns a low-level network failure into something an employee can act on.
function describeNetworkError(error, url) {
  let host = '';
  try { host = new URL(url).host; } catch {}
  const code = error?.cause?.code || error?.code || '';
  if (error?.status) return error.message;
  if (/TIMEOUT|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET/i.test(code) || /fetch failed|aborted/i.test(error?.message || '')) {
    return `The company dashboard (${host || 'server'}) is not responding (${code || 'no connection'}). The website may be down, or its host may be blocking this network.`;
  }
  return error?.message || 'Unknown network error.';
}

function hmac(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

class ControlClient {
  constructor({ config, statePath, credentialStore, device, fetchImpl = globalThis.fetch, now = () => Date.now(), logger = {} }) {
    this.url = config?.url || '';
    // The primary address first, then any spares. Whichever answers is kept as
    // the one to try first next time.
    this.urls = [this.url, ...(config?.fallbackUrls || [])].filter(Boolean);
    this.urlIndex = 0;
    this.enrollmentKey = config?.enrollmentKey || '';
    this.statePath = statePath;
    this.queuePath = statePath.replace(/\.json$/, '') + '-events.json';
    this.credentialStore = credentialStore;
    this.device = device;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.logger = logger;

    this.local = null;          // { deviceId, enrolledAt, approval?, approvalCheckedAt? }
    this.approval = 'unknown';  // 'approved' | 'blocked' | 'pending' | 'unknown'
    this.approvalCheckedAt = 0;
    this.lastError = null;
    this.failures = 0;          // consecutive failed requests, for backoff
    this.graceMs = Number(config?.offlineGraceMinutes) > 0 ? Number(config.offlineGraceMinutes) * 60 * 1000 : APPROVAL_FRESH_MS;
    this.heartbeatTimer = null;
    this.flushing = null;
    // A remote command the dashboard can set for this device, e.g. 'wipe'.
    this.onCommand = null;
    this.dispatchedCommands = new Set();
  }

  // Applies everything the server returned on an enroll/heartbeat: the approval
  // decision and any pending remote command for this device.
  handleResponse(data) {
    this.applyApproval(data.approval);
    if (data.command) this.maybeDispatch(String(data.command));
  }

  // Runs a server command once per app run. The dashboard keeps returning it
  // until the app confirms, so the guard stops it firing repeatedly.
  maybeDispatch(command) {
    if (this.dispatchedCommands.has(command) || typeof this.onCommand !== 'function') return;
    this.dispatchedCommands.add(command);
    Promise.resolve(this.onCommand(command)).catch((error) => {
      this.logger.warn?.('control-command-failed', { command, message: error.message });
    });
  }

  // Tells the dashboard a command has been carried out, so it clears it and
  // records it. Called before a wipe deletes the local identity.
  async confirmCommand(command) {
    if (!this.enabled || !this.loadIdentity()) return;
    await this.request('command-done', { command });
  }

  get enabled() {
    return Boolean(this.url);
  }

  // The address currently being used, which may be a spare.
  activeUrl() {
    return this.urls[this.urlIndex] || this.url;
  }

  // The owner-facing state the UI shows in Settings.
  snapshot() {
    return {
      enabled: this.enabled,
      url: this.activeUrl(),
      usingFallback: this.urlIndex > 0,
      deviceId: this.local?.deviceId || null,
      approval: this.enabled ? this.approval : 'disabled',
      approvalCheckedAt: this.approvalCheckedAt || null,
      error: this.lastError
    };
  }

  loadIdentity() {
    if (this.local) return this.local;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (parsed && typeof parsed.deviceId === 'string') {
        this.local = parsed;
        // The last decision the dashboard confirmed survives a restart, so a
        // short dashboard outage does not stop an approved computer at once.
        if (this.approval === 'unknown' && ['approved', 'blocked', 'pending'].includes(parsed.approval)) {
          this.approval = parsed.approval;
          this.approvalCheckedAt = Number(parsed.approvalCheckedAt) || 0;
        }
      }
    } catch {
      // No identity yet; enrollment creates one.
    }
    return this.local;
  }

  saveIdentity(identity) {
    this.local = identity;
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const temp = `${this.statePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(identity, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.statePath);
  }

  deviceSecret() {
    // credentialStore may be passed as the store itself or as a getter, since
    // on the desktop it is created during runtime initialization, after this
    // client is constructed.
    const store = typeof this.credentialStore === 'function' ? this.credentialStore() : this.credentialStore;
    if (!store) throw new Error('The credential store is not ready yet.');
    return store.getOrCreate(DEVICE_SECRET_KEY, () => crypto.randomBytes(32).toString('hex'));
  }

  // Tries the addresses in turn until one answers. A reply from the server —
  // even a refusal — means that address works, so it is kept and returned; only
  // a failure to connect moves on to the next.
  async request(endpoint, payload, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const body = JSON.stringify(payload);
    const signature = this.local ? hmac(this.deviceSecret(), body) : '';
    let lastError = new Error('No company dashboard address is configured.');
    for (let attempt = 0; attempt < Math.max(1, this.urls.length); attempt++) {
      const index = (this.urlIndex + attempt) % this.urls.length;
      try {
        const data = await this.send(this.urls[index], endpoint, body, signature, timeoutMs);
        if (index !== this.urlIndex) {
          this.urlIndex = index;
          this.logger.warn?.('control-using-fallback-url', { url: this.urls[index] });
        }
        return data;
      } catch (error) {
        if (error.status) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  async send(baseUrl, endpoint, body, signature, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(`${baseUrl}/${endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brainpress-device': this.local?.deviceId || '',
          'x-brainpress-signature': signature
        },
        body,
        signal: controller.signal
      });
      const text = await response.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
      if (!response.ok) {
        const message = data.error || `The company dashboard replied ${response.status}.`;
        const error = new Error(message);
        error.status = response.status;
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  // Registers this computer once. Safe to call on every launch: an already
  // enrolled device just refreshes its details and re-reads its approval.
  async enroll() {
    if (!this.enabled) return;
    this.loadIdentity();
    const info = this.device.info();
    if (!this.local) {
      // The device secret is shared with the dashboard once, over HTTPS, so it
      // can verify the signature on every later request. It never leaves here
      // again and is stored in Windows credential protection.
      const data = await this.request('enroll', {
        enrollmentKey: this.enrollmentKey,
        deviceSecret: this.deviceSecret(),
        device: info
      });
      if (!data.deviceId) throw new Error('The company dashboard did not return a device id.');
      this.saveIdentity({ deviceId: String(data.deviceId), enrolledAt: new Date(this.now()).toISOString() });
      this.handleResponse(data);
    } else {
      await this.heartbeat(info);
    }
  }

  applyApproval(approval) {
    if (['approved', 'blocked', 'pending'].includes(approval)) {
      this.approval = approval;
      this.approvalCheckedAt = this.now();
      this.lastError = null;
      this.failures = 0;
      if (this.local && (this.local.approval !== approval || this.now() - (this.local.approvalCheckedAt || 0) > 60 * 1000)) {
        try {
          this.saveIdentity({ ...this.local, approval, approvalCheckedAt: this.approvalCheckedAt });
        } catch { /* remembering is best-effort */ }
      }
    }
    return this.approval;
  }

  async heartbeat(info = this.device.info()) {
    if (!this.enabled || !this.loadIdentity()) return;
    try {
      const data = await this.request(
        'heartbeat',
        { device: info, at: new Date(this.now()).toISOString() },
        { timeoutMs: HEARTBEAT_TIMEOUT_MS }
      );
      this.handleResponse(data);
    } catch (error) {
      this.failures += 1;
      this.lastError = describeNetworkError(error, this.activeUrl());
      this.logger.warn?.('control-heartbeat-failed', { message: this.lastError });
    }
  }

  // After failures, wait longer between heartbeats (1, 2, 4 … up to 10 min) so
  // an unreachable dashboard is not hammered — hosts' firewalls block IPs that
  // keep retrying.
  nextHeartbeatDelay() {
    if (!this.failures) return HEARTBEAT_MS;
    return Math.min(HEARTBEAT_MS * 2 ** Math.min(this.failures, 4), 10 * 60 * 1000);
  }

  startHeartbeat() {
    if (!this.enabled || this.heartbeatTimer) return;
    const tick = () => {
      this.heartbeatTimer = setTimeout(async () => {
        await this.heartbeat().catch(() => {});
        if (!this.failures) await this.flush().catch(() => {});
        if (this.heartbeatTimer) tick();
      }, this.nextHeartbeatDelay());
      this.heartbeatTimer.unref?.();
    };
    tick();
  }

  stop() {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  // Called before every cPanel action. Throws when this machine is not an
  // approved, currently-confirmed device, so a blocked or unenrolled install
  // cannot pull, push, restore, delete, or log in as admin.
  async requireApproval(action) {
    if (!this.enabled) return;
    // Re-check with the dashboard before a cPanel action, so an approve or block
    // the owner just made takes effect on the next action rather than waiting
    // for the scheduled heartbeat. A confirmation from the last few seconds is
    // reused, so a run of actions does not pay for a round trip each time.
    if (this.now() - this.approvalCheckedAt > RECHECK_AFTER_MS) {
      try {
        await this.heartbeat();
      } catch {
        // handled below by the approval check and the freshness window
      }
    }
    const unreachable = this.failures > 0;
    if (this.approval === 'blocked') {
      throw new Error('This computer has been blocked by your company. Contact the Brain Press administrator.');
    }
    if (this.approval === 'unknown' && unreachable) {
      throw new Error(`Brain Press can't reach your company dashboard, so cPanel actions are paused until it is reachable again. ${this.lastError || ''}`.trim());
    }
    if (this.approval === 'pending' || this.approval === 'unknown') {
      throw new Error('This computer is waiting for approval from your company before it can use cPanel accounts.');
    }
    if (this.now() - this.approvalCheckedAt > this.graceMs) {
      throw new Error(`Brain Press could not confirm this computer with your company dashboard recently, so cPanel actions are paused. ${this.lastError || 'Check your internet connection and try again.'}`.trim());
    }
    // The caller records the action (with its outcome) via logEvent; gating and
    // logging are kept separate so a failed action is still logged as a failure.
  }

  // Appends an audit event to the local queue, then tries to send it. Events
  // survive restarts and bad connections, so nothing an employee does is lost.
  logEvent(event) {
    if (!this.enabled) return;
    const queue = this.readQueue();
    queue.push({
      id: crypto.randomBytes(8).toString('hex'),
      at: new Date(this.now()).toISOString(),
      ...event
    });
    if (queue.length > MAX_QUEUED_EVENTS) queue.splice(0, queue.length - MAX_QUEUED_EVENTS);
    this.writeQueue(queue);
    this.flush().catch(() => {});
  }

  readQueue() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.queuePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  writeQueue(queue) {
    fs.mkdirSync(path.dirname(this.queuePath), { recursive: true });
    const temp = `${this.queuePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(queue), { mode: 0o600 });
    fs.renameSync(temp, this.queuePath);
  }

  // Sends queued audit events. Calls are serialized so a later flush waits for
  // an in-flight one instead of racing it. Events are one-way: delivering them
  // never refreshes the approval clock that gates cPanel actions, so a stale
  // audit round-trip cannot stand in for a real heartbeat.
  flush() {
    if (!this.enabled) return Promise.resolve();
    this.flushing = Promise.resolve(this.flushing).catch(() => {}).then(() => this.flushOnce());
    return this.flushing;
  }

  async flushOnce() {
    if (!this.loadIdentity()) return;
    const queue = this.readQueue();
    if (!queue.length) return;
    try {
      const batch = queue.slice(0, 200);
      await this.request('events', { events: batch });
      const sent = new Set(batch.map((event) => event.id));
      this.writeQueue(this.readQueue().filter((event) => !sent.has(event.id)));
      this.lastError = null;
    } catch (error) {
      this.lastError = error.message;
      this.logger.warn?.('control-events-failed', { message: error.message });
    }
  }
}

module.exports = { ControlClient, loadControlConfig, normalizeControlUrl, APPROVAL_FRESH_MS, HEARTBEAT_MS };
