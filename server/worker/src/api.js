// The part the desktop app talks to. The contract is exactly the one the PHP
// version uses, so moving a fleet across is only a change of address:
//
//   POST <base>/enroll        register a computer (needs the enrolment key)
//   POST <base>/heartbeat     report in and read this computer's approval
//   POST <base>/events        deliver queued audit events
//   POST <base>/command-done  confirm a command (a wipe) was carried out
//
// Every call after enrolment carries the device id and an HMAC-SHA256 of the
// exact request body, made with the secret shared once at enrolment.

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

export const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

// Cloudflare gives the real visitor address here, so an employee's own IP is
// recorded rather than a proxy's.
export const clientIp = (request) =>
  (request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim().slice(0, 45);

const encoder = new TextEncoder();

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(signed)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Compares without letting the time taken reveal how much matched.
export function sameSecret(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export const randomHex = (bytes) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

const text = (value, max) => String(value ?? '').slice(0, max);

// Stores an inventory list (accounts or sites) as compact JSON, capped so one
// computer cannot bloat its row.
const inventory = (value) => (Array.isArray(value) ? JSON.stringify(value).slice(0, 60000) : null);

const devicePublic = (device) => ({
  deviceId: device.id,
  approval: device.status,
  command: device.pending_command || ''
});

async function deviceFor(env, request, body) {
  const id = request.headers.get('x-brainpress-device') || '';
  const device = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(id).first();
  if (!device) return { error: json({ error: 'Unknown device.' }, 403) };
  const expected = await hmacHex(device.secret, body);
  if (!sameSecret(expected, request.headers.get('x-brainpress-signature') || '')) {
    return { error: json({ error: 'Bad signature.' }, 403) };
  }
  return { device };
}

export async function handleApi(action, request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only.' }, 405);

  const body = await request.text();
  let input = {};
  try { input = JSON.parse(body || '{}'); } catch { input = {}; }
  const at = now();
  const ip = clientIp(request);

  if (action === 'enroll') {
    if (!sameSecret(env.ENROLLMENT_KEY || '', input.enrollmentKey || '')) {
      return json({ error: 'Wrong enrollment key.' }, 403);
    }
    const secret = String(input.deviceSecret || '');
    if (secret.length < 32) return json({ error: 'A device secret is required.' }, 400);

    const device = input.device || {};
    const id = randomHex(12);
    const status = String(env.AUTO_APPROVE ?? 'true') === 'false' ? 'pending' : 'approved';
    await env.DB.prepare(
      `INSERT INTO devices (id, secret, hostname, os_user, platform, app_version, status,
         enrolled_at, last_seen_at, last_ip, accounts, sites)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      id, secret, text(device.hostname, 190), text(device.osUser, 190), text(device.platform, 190),
      text(device.appVersion, 40), status, at, at, ip, inventory(device.accounts), inventory(device.sites)
    ).run();

    // The enrolment itself is the first entry in that computer's history.
    await env.DB.prepare(
      `INSERT OR IGNORE INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
       VALUES (?,?,?,?,?,'enroll','enroll','ok',?)`
    ).bind(randomHex(12), id, at, at, ip, JSON.stringify(device)).run();

    return json({ deviceId: id, approval: status, command: '' });
  }

  const found = await deviceFor(env, request, body);
  if (found.error) return found.error;
  const device = found.device;

  if (action === 'heartbeat') {
    const info = input.device || {};
    await env.DB.prepare(
      `UPDATE devices SET last_seen_at = ?, last_ip = ?, hostname = ?, os_user = ?,
         platform = ?, app_version = ?, accounts = ?, sites = ? WHERE id = ?`
    ).bind(
      at, ip,
      text(info.hostname ?? device.hostname, 190), text(info.osUser ?? device.os_user, 190),
      text(info.platform ?? device.platform, 190), text(info.appVersion ?? device.app_version, 40),
      inventory(info.accounts), inventory(info.sites), device.id
    ).run();
    return json(devicePublic(device));
  }

  if (action === 'events') {
    const events = Array.isArray(input.events) ? input.events.slice(0, 500) : [];
    const insert = env.DB.prepare(
      `INSERT OR IGNORE INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
       VALUES (?,?,?,?,?,?,?,?,?)`
    );
    const rows = events.filter((event) => event && typeof event === 'object').map((event) => {
      let detail = event.detail ?? null;
      if (event.message) detail = { ...(detail && typeof detail === 'object' ? detail : {}), message: event.message };
      return insert.bind(
        text(event.id || randomHex(12), 32), device.id,
        sqlTime(event.at) || at, at, ip,
        text(event.type, 40), text(event.action, 40), text(event.outcome, 20),
        detail === null ? null : JSON.stringify(detail)
      );
    });
    rows.push(env.DB.prepare('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?').bind(at, ip, device.id));
    await env.DB.batch(rows);
    return json(devicePublic(device));
  }

  if (action === 'command-done') {
    const command = text(input.command, 20);
    await env.DB.batch([
      env.DB.prepare('UPDATE devices SET pending_command = "", command_done_at = ? WHERE id = ? AND pending_command = ?')
        .bind(at, device.id, command),
      env.DB.prepare(
        `INSERT OR IGNORE INTO events (event_uid, device_id, at, received_at, ip, type, action, outcome, detail)
         VALUES (?,?,?,?,?,'command',?,'ok',NULL)`
      ).bind(randomHex(12), device.id, at, at, ip, command)
    ]);
    return json(devicePublic(device));
  }

  return json({ error: 'Unknown action.' }, 404);
}

function sqlTime(value) {
  const time = Date.parse(String(value || ''));
  return Number.isNaN(time) ? null : new Date(time).toISOString().replace('T', ' ').slice(0, 19);
}
