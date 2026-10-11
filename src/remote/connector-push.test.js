const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SyncManager } = require('./sync-manager');
const { buildAccount, buildLiveTarget } = require('./accounts');

// A fake connector that records the order of operations and writes any files it
// is asked to "download", so the orchestration can be checked without FTPS,
// PHP, or MySQL.
function fakeConnector(calls) {
  return {
    url: '',
    async deploy() { calls.push('deploy'); },
    async ping() { calls.push('ping'); return { prefix: 'wp_', tables: ['wp_posts', 'wp_options'], stats: { siteUrl: 'https://live.com', posts: 5, comments: 1, users: 2 } }; },
    async backup(dir) { calls.push(`backup:${dir.includes('backup-')}`); },
    async downloadFile(remote, local) { calls.push('download'); fs.writeFileSync(local, 'x'); },
    async uploadFile(local, remote) { calls.push(remote.includes('files') ? 'upload:files' : 'upload:database'); },
    async extractFiles() { calls.push('extract'); },
    async importDatabase() { calls.push('import'); },
    async remove() { calls.push('remove'); }
  };
}

function makeManager(calls) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-live-'));
  // A theme folder so pushPaths finds something to send for the files step.
  fs.mkdirSync(path.join(dir, 'wp-content', 'themes', 'shop-theme'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'wp-content', 'themes', 'shop-theme', 'style.css'), '/* theme */');
  const paths = { cache: path.join(dir, 'cache'), backups: path.join(dir, 'backups') };
  const account = buildAccount({ type: 'connector', host: 'ftp.live.com', username: 'liveftp', webRoots: 'public_html' });
  const config = {
    id: 's1', name: 'Shop', slug: 'shop', folderPath: dir, port: 8080,
    database: { name: 'shop_db', tablePrefix: 'wp_' },
    liveTarget: buildLiveTarget({ account, remotePath: 'public_html/shop', liveUrl: 'https://live.com' })
  };
  const siteManager = {
    updateConfig(site, mutate) { mutate(config); return { ...config }; }
  };
  const manager = new SyncManager({
    runtime: { paths, credentialStore: { get: () => 'secret-value' } },
    siteManager,
    getAccounts: () => [account]
  });
  // Stub the local build steps (they need WP-CLI/MariaDB) and the connector.
  manager.connectorFor = () => fakeConnector(calls);
  manager.buildFilesArchive = async (_site, _paths, archive) => { fs.mkdirSync(path.dirname(archive), { recursive: true }); fs.writeFileSync(archive, 'tar'); };
  manager.buildDatabaseFile = async (_site, _rewrite, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'sql'); };
  return { manager, config };
}

test('a live push deploys, backs up, applies files then database, and removes the connector', async () => {
  const calls = [];
  const { manager, config } = makeManager(calls);
  const result = await manager.pushToLive(config, {
    scopes: { themes: true, database: true },
    confirmation: 'shop',
    acknowledgeDrift: true
  });
  assert.deepEqual(calls, [
    'deploy', 'ping', 'backup:true', 'download',
    'upload:files', 'extract',
    'upload:database', 'import',
    'ping', 'remove'
  ]);
  assert.equal(result.site.liveTarget.history[0].type, 'push-live');
  assert.deepEqual(result.site.liveTarget.history[0].scopes, ['database', 'themes']);
});

test('a live push refuses the wrong confirmation word', async () => {
  const { manager, config } = makeManager([]);
  await assert.rejects(() => manager.pushToLive(config, { scopes: { database: true }, confirmation: 'wrong', acknowledgeDrift: true }), /Type shop/);
});

test('a live database push stops on drift unless acknowledged', async () => {
  const { manager, config } = makeManager([]);
  // No baseline recorded yet, so drift is "unknown" and must be acknowledged.
  await assert.rejects(() => manager.pushToLive(config, { scopes: { database: true }, confirmation: 'shop' }), /may have changed|no record/i);
});

test('the connector is removed even when a step fails', async () => {
  const calls = [];
  const { manager, config } = makeManager(calls);
  manager.connectorFor = () => {
    const c = fakeConnector(calls);
    c.importDatabase = async () => { throw new Error('import blew up'); };
    return c;
  };
  await assert.rejects(() => manager.pushToLive(config, { scopes: { database: true }, confirmation: 'shop', acknowledgeDrift: true }), /import blew up/);
  assert.ok(calls.includes('remove'), 'connector removed on failure');
});
