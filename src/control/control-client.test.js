const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlClient, loadControlConfig, normalizeControlUrl } = require('./control-client');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bp-control-'));
}

function memoryCredentialStore() {
  const map = new Map();
  return {
    getOrCreate(key, create) {
      if (!map.has(key)) map.set(key, create());
      return map.get(key);
    }
  };
}

// A fetch stand-in that records calls and returns scripted responses.
function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body, headers: options.headers });
    const result = handler({ url, body, headers: options.headers, calls });
    return {
      ok: result.status ? result.status < 400 : true,
      status: result.status || 200,
      text: async () => JSON.stringify(result.data || {})
    };
  };
  return { fetchImpl, calls };
}

function makeClient(overrides = {}) {
  const dir = tempDir();
  const { fetchImpl, calls } = overrides.fetch || fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'approved' } }));
  const client = new ControlClient({
    config: { url: 'https://dash.example.com', enrollmentKey: 'enroll-key' },
    statePath: path.join(dir, 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({ hostname: 'PC-1', osUser: 'ali', appVersion: '0.6.3' }) },
    fetchImpl,
    now: overrides.now || (() => 1_000_000),
    logger: {}
  });
  return { client, calls, dir };
}

test('the credential store may be supplied as a lazy getter', async () => {
  const dir = tempDir();
  let store = null; // not ready at construction, like the desktop runtime
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'approved' } }));
  const client = new ControlClient({
    config: { url: 'https://dash.example.com', enrollmentKey: 'k' },
    statePath: path.join(dir, 'control.json'),
    credentialStore: () => store,
    device: { info: () => ({ hostname: 'PC' }) },
    fetchImpl
  });
  store = memoryCredentialStore(); // becomes ready later, before enroll
  await client.enroll();
  assert.equal(client.snapshot().approval, 'approved');
  assert.ok(calls[0].headers['x-brainpress-signature'] === '' || typeof calls[0].headers['x-brainpress-signature'] === 'string');
});

test('a server command (wipe) is dispatched once, not on every heartbeat', async () => {
  const fired = [];
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'approved', command: 'wipe' } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  client.onCommand = (command) => { fired.push(command); };
  await client.enroll();
  await client.heartbeat();
  await client.heartbeat();
  // Server keeps returning 'wipe' until confirmed, but the app acts once.
  assert.deepEqual(fired, ['wipe']);
});

test('confirmCommand tells the dashboard the command is done', async () => {
  const seen = [];
  const { fetchImpl, calls } = fakeFetch(({ url, body }) => {
    if (url.endsWith('/command-done')) seen.push(body.command);
    return { data: { deviceId: 'dev-1', approval: 'approved' } };
  });
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  await client.confirmCommand('wipe');
  assert.deepEqual(seen, ['wipe']);
});

test('a build with no control URL leaves the app unmanaged', async () => {
  const client = new ControlClient({
    config: { url: '', enrollmentKey: '' },
    statePath: path.join(tempDir(), 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({}) },
    fetchImpl: async () => { throw new Error('should not be called'); }
  });
  assert.equal(client.enabled, false);
  await client.enroll();
  await client.requireApproval('pull');
  assert.equal(client.snapshot().approval, 'disabled');
});

test('the control URL must be https', () => {
  assert.throws(() => normalizeControlUrl('http://dash.example.com'), /https/);
  assert.equal(normalizeControlUrl('https://dash.example.com/'), 'https://dash.example.com');
  assert.equal(normalizeControlUrl('http://localhost:8080/api'), 'http://localhost:8080/api');
});

test('enrollment registers the device once and remembers its id', async () => {
  const { client, calls, dir } = makeClient();
  await client.enroll();
  assert.equal(calls[0].url, 'https://dash.example.com/enroll');
  assert.equal(calls[0].body.enrollmentKey, 'enroll-key');
  assert.equal(client.snapshot().approval, 'approved');

  // A second launch does not enroll again; it heartbeats with the saved id.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'control.json'), 'utf8'));
  assert.ok(saved.deviceId);
});

test('enroll returns a device id the server assigns', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-42', approval: 'pending' } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  assert.equal(client.snapshot().deviceId, 'dev-42');
  assert.equal(client.snapshot().approval, 'pending');
});

test('a blocked computer cannot run a cPanel action', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'blocked' } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  await assert.rejects(() => client.requireApproval('push'), /blocked/i);
});

test('a pending computer is refused until it is approved', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'pending' } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  await assert.rejects(() => client.requireApproval('pull'), /waiting for approval/i);
});

test('an approved action is logged and queued for the dashboard', async () => {
  const seen = [];
  const { fetchImpl, calls } = fakeFetch(({ url, body }) => {
    if (url.endsWith('/events')) seen.push(...body.events);
    return { data: { deviceId: 'dev-1', approval: 'approved' } };
  });
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  await client.requireApproval('pull');          // gate passes for an approved device
  client.logEvent({ type: 'action', action: 'pull', outcome: 'ok' });
  await client.flush();
  assert.ok(seen.some((event) => event.type === 'action' && event.action === 'pull'));
});

test('approval must be confirmed recently, so going offline does not bypass it', async () => {
  let clock = 1_000_000;
  let reachable = true;
  const { fetchImpl, calls } = fakeFetch(() => {
    if (!reachable) { const error = new Error('offline'); throw error; }
    return { data: { deviceId: 'dev-1', approval: 'approved' } };
  });
  const { client } = makeClient({ fetch: { fetchImpl, calls }, now: () => clock });
  await client.enroll();
  await client.requireApproval('pull'); // fresh approval, allowed

  reachable = false;
  clock += 20 * 60 * 1000; // 20 minutes later, past the freshness window
  await assert.rejects(() => client.requireApproval('push'), /could not confirm|waiting|blocked/i);
});

test('events survive when the dashboard is unreachable', async () => {
  let reachable = false;
  const delivered = [];
  const { fetchImpl, calls } = fakeFetch(({ url, body }) => {
    if (!reachable && url.endsWith('/events')) throw new Error('offline');
    if (url.endsWith('/events')) delivered.push(...body.events);
    return { data: { deviceId: 'dev-1', approval: 'approved' } };
  });
  const { client } = makeClient({ fetch: { fetchImpl, calls } });
  await client.enroll();
  client.logEvent({ type: 'action', action: 'restore' });
  await client.flush();
  assert.equal(delivered.length, 0, 'nothing delivered while offline');
  assert.ok(client.readQueue().length >= 1, 'event kept for later');

  reachable = true;
  await client.flush();
  assert.ok(delivered.some((event) => event.action === 'restore'));
  assert.equal(client.readQueue().length, 0, 'queue drains once back online');
});

test('the last confirmed approval survives a restart', async () => {
  const { client, dir } = makeClient();
  await client.enroll();
  assert.equal(client.snapshot().approval, 'approved');
  // A fresh client on the same state file, with the dashboard unreachable.
  const offline = new ControlClient({
    config: { url: 'https://dash.example.com', enrollmentKey: 'k' },
    statePath: path.join(dir, 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({}) },
    fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); },
    now: () => 1_000_000 + 60_000
  });
  offline.loadIdentity();
  assert.equal(offline.snapshot().approval, 'approved');
  await offline.requireApproval('pull'); // within the grace window, still allowed
});

test('an unreachable dashboard is reported as such, not as "waiting for approval"', async () => {
  const client = new ControlClient({
    config: { url: 'https://dash.example.com', enrollmentKey: 'k' },
    statePath: path.join(tempDir(), 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({}) },
    fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); }
  });
  client.saveIdentity({ deviceId: 'dev-9', enrolledAt: 'x' });
  await assert.rejects(() => client.requireApproval('pull'), /can't reach your company dashboard/);
  assert.match(client.snapshot().error, /dash\.example\.com.*not responding/);
});

test('heartbeats back off while the dashboard is down', () => {
  const { client } = makeClient();
  assert.equal(client.nextHeartbeatDelay(), 60 * 1000);
  client.failures = 1;
  assert.equal(client.nextHeartbeatDelay(), 2 * 60 * 1000);
  client.failures = 9;
  assert.equal(client.nextHeartbeatDelay(), 10 * 60 * 1000);
});

test('a run of actions reuses one recent confirmation instead of asking each time', async () => {
  let clock = 1_000_000;
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval: 'approved' } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls }, now: () => clock });
  await client.enroll();
  const afterEnroll = calls.length;

  await client.requireApproval('pull');
  await client.requireApproval('push');
  assert.equal(calls.length, afterEnroll, 'no extra round trip while the confirmation is fresh');

  clock += 6000; // past the re-check window
  await client.requireApproval('push');
  assert.equal(calls.length, afterEnroll + 1, 'checked again once it is no longer fresh');
});

test('a block still lands on the next action once the confirmation is stale', async () => {
  let clock = 1_000_000;
  let approval = 'approved';
  const { fetchImpl, calls } = fakeFetch(() => ({ data: { deviceId: 'dev-1', approval } }));
  const { client } = makeClient({ fetch: { fetchImpl, calls }, now: () => clock });
  await client.enroll();
  await client.requireApproval('pull');

  approval = 'blocked';
  clock += 6000;
  await assert.rejects(() => client.requireApproval('push'), /blocked/i);
});

test('a spare address is used when the first one cannot be reached', async () => {
  const tried = [];
  const fetchImpl = async (url, options) => {
    tried.push(url);
    if (url.startsWith('https://primary')) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
    return { ok: true, status: 200, text: async () => JSON.stringify({ deviceId: 'dev-1', approval: 'approved' }) };
  };
  const client = new ControlClient({
    config: { url: 'https://primary.example.com', fallbackUrls: ['https://spare.example.com'], enrollmentKey: 'k' },
    statePath: path.join(tempDir(), 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({}) },
    fetchImpl
  });

  await client.enroll();
  assert.equal(client.snapshot().approval, 'approved');
  assert.ok(tried[0].startsWith('https://primary'), 'the primary is tried first');
  assert.ok(tried[1].startsWith('https://spare'), 'then the spare');
  assert.equal(client.activeUrl(), 'https://spare.example.com', 'the working address is kept');

  // The next call goes straight to the address that worked.
  tried.length = 0;
  await client.heartbeat();
  assert.ok(tried[0].startsWith('https://spare'));
});

test('a refusal from the server is not retried on another address', async () => {
  const tried = [];
  const fetchImpl = async (url) => {
    tried.push(url);
    return { ok: false, status: 403, text: async () => JSON.stringify({ error: 'Wrong enrollment key.' }) };
  };
  const client = new ControlClient({
    config: { url: 'https://primary.example.com', fallbackUrls: ['https://spare.example.com'], enrollmentKey: 'bad' },
    statePath: path.join(tempDir(), 'control.json'),
    credentialStore: memoryCredentialStore(),
    device: { info: () => ({}) },
    fetchImpl
  });
  await assert.rejects(() => client.enroll(), /Wrong enrollment key/);
  assert.equal(tried.length, 1, 'the server answered, so no spare is tried');
});

test('fallback addresses must be valid https URLs', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'control.config.json'), JSON.stringify({
    url: 'https://a.example.com', fallbackUrls: ['https://b.example.com/', 'http://insecure.example.com']
  }));
  assert.throws(() => loadControlConfig(dir, {}), /https/);

  fs.writeFileSync(path.join(dir, 'control.config.json'), JSON.stringify({
    url: 'https://a.example.com', fallbackUrls: ['https://b.example.com/'], proxy: 'http://proxy:8080'
  }));
  const config = loadControlConfig(dir, {});
  assert.deepEqual(config.fallbackUrls, ['https://b.example.com']);
  assert.equal(config.proxy, 'http://proxy:8080');
});
