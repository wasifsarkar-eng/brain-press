const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const crypto = require('node:crypto');
const { ConnectorClient } = require('./connector-client');

const SECRET = 'a'.repeat(40);

// A stand-in connector that verifies the signature exactly as the PHP connector
// does — HMAC-SHA256 over `timestamp + "\n" + rawBody` — then replies per action.
function startFakeConnector(secret = SECRET) {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const ts = req.headers['x-bp-timestamp'] || '';
      const sig = req.headers['x-bp-signature'] || '';
      const expected = crypto.createHmac('sha256', secret).update(`${ts}\n${raw}`).digest('hex');
      const reply = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return reply(403, { ok: false, error: 'stale' });
      if (sig !== expected) return reply(403, { ok: false, error: 'Bad signature.' });
      const body = JSON.parse(raw);
      received.push(body);
      if (body.action === 'ping') return reply(200, { ok: true, prefix: 'wp_', tables: ['wp_posts'], zip: true });
      if (body.action === 'boom') return reply(500, { ok: false, error: 'kaboom' });
      reply(200, { ok: true, echoed: body });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, received, url: `http://127.0.0.1:${port}/brainpress-connector.php` });
    });
  });
}

test('a signed ping is accepted and its data returned', async () => {
  const { server, url } = await startFakeConnector();
  try {
    const client = new ConnectorClient({ url, secret: SECRET });
    const data = await client.ping();
    assert.equal(data.prefix, 'wp_');
    assert.deepEqual(data.tables, ['wp_posts']);
  } finally {
    server.close();
  }
});

test('the signature matches what the connector computes; a wrong secret is refused', async () => {
  const { server, url } = await startFakeConnector();
  try {
    const wrong = new ConnectorClient({ url, secret: 'b'.repeat(40) });
    await assert.rejects(() => wrong.ping(), /Bad signature|403/);
  } finally {
    server.close();
  }
});

test('actions send the right body to the connector', async () => {
  const { server, received, url } = await startFakeConnector();
  try {
    const client = new ConnectorClient({ url, secret: SECRET });
    await client.exportDatabase('bp-work/export.sql.gz');
    await client.importDatabase('bp-work/push.sql.gz');
    await client.archiveFiles('bp-work/files.zip', ['wp-content/uploads']);
    await client.extractFiles('bp-work/push.zip');
    assert.deepEqual(received[0], { action: 'export-db', out: 'bp-work/export.sql.gz' });
    assert.deepEqual(received[1], { action: 'import-db', file: 'bp-work/push.sql.gz' });
    assert.deepEqual(received[2], { action: 'archive', out: 'bp-work/files.zip', exclude: ['wp-content/uploads'] });
    assert.deepEqual(received[3], { action: 'extract', file: 'bp-work/push.zip' });
  } finally {
    server.close();
  }
});

test('a connector error is surfaced as an exception', async () => {
  const { server, url } = await startFakeConnector();
  try {
    const client = new ConnectorClient({ url, secret: SECRET });
    await assert.rejects(() => client.call('boom'), /kaboom/);
  } finally {
    server.close();
  }
});

test('calling without a URL fails fast', async () => {
  const client = new ConnectorClient({ secret: SECRET });
  await assert.rejects(() => client.ping(), /No connector URL/);
});

test('the transfer kind resolves from the ftp config', () => {
  assert.equal(new ConnectorClient({ ftp: { transfer: 'sftp' } }).transferKind(), 'sftp');
  assert.equal(new ConnectorClient({ ftp: { transfer: 'ftp' } }).transferKind(), 'ftp');
  assert.equal(new ConnectorClient({ ftp: { secure: false } }).transferKind(), 'ftp');
  assert.equal(new ConnectorClient({ ftp: {} }).transferKind(), 'ftps');
  assert.equal(new ConnectorClient({ ftp: { remoteDir: 'public_html/shop' } }).remotePath('bp/x.gz'), 'public_html/shop/bp/x.gz');
});
