const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { text } = require('node:stream/consumers');
const test = require('node:test');
const { assertPathInAccount, buildAccount, findAccountForLink } = require('./accounts');
const { SessionPool } = require('./session-pool');
const { normalizeRemotePath, remoteProjectKey, shellQuote } = require('./shell');
const { MysqlCompatTransform } = require('./sql-compat');
const { describeDrift } = require('./sync-manager');
const { applyUrlRewrite, buildUrlRewrite } = require('./url-rewrite');
const { adaptWpConfigForLocal, parseDbHost, parseWpConfig } = require('./wp-config');

const HOST_CONFIG = `<?php
define( 'DB_NAME', 'acct_wp123' );
define( 'DB_USER', 'acct_wp123' );
define( "DB_PASSWORD", 'it\\'s "quoted" #1 \\\\ $x' );
define('DB_HOST', 'localhost:/var/lib/mysql/mysql.sock');
define( 'FORCE_SSL_ADMIN', true );
define( 'WP_MEMORY_LIMIT', '256M' );
$table_prefix = 'wpab_';
/* That's all, stop editing! Happy publishing. */
require_once ABSPATH . 'wp-settings.php';
`;

test('wp-config values are read as literals, including escaped quotes', () => {
  const config = parseWpConfig(HOST_CONFIG);
  assert.equal(config.database, 'acct_wp123');
  assert.equal(config.password, `it's "quoted" #1 \\ $x`);
  assert.equal(config.tablePrefix, 'wpab_');
  assert.deepEqual(config.connection, { host: 'localhost', port: null, socket: '/var/lib/mysql/mysql.sock' });
});

test('wp-config with computed credentials or multisite is recognized', () => {
  assert.throws(() => parseWpConfig(HOST_CONFIG.replace(`'acct_wp123' );\ndefine( 'DB_USER'`, `getenv('DB') );\ndefine( 'DB_USER'`)), /computes DB_NAME/);
  assert.equal(parseWpConfig(`${HOST_CONFIG}\ndefine( 'MULTISITE', true );`).multisite, true);
  assert.throws(() => parseWpConfig(HOST_CONFIG.replace("'wpab_'", "'wp-ab'")), /table_prefix/);
});

test('database hosts parse ports, sockets, and IPv6', () => {
  assert.deepEqual(parseDbHost('127.0.0.1:3307'), { host: '127.0.0.1', port: 3307, socket: null });
  assert.deepEqual(parseDbHost('db.example.com'), { host: 'db.example.com', port: null, socket: null });
  assert.deepEqual(parseDbHost('[::1]:3306'), { host: '::1', port: 3306, socket: null });
});

test('a pulled wp-config points at the local database and keeps custom settings', () => {
  const local = adaptWpConfigForLocal(HOST_CONFIG, {
    database: 'brainpress_site_1', user: 'brainpress_site_1', password: "l0cal'pw", host: '127.0.0.1', port: 3310, url: 'http://localhost:8012'
  });
  const parsed = parseWpConfig(local);
  assert.equal(parsed.database, 'brainpress_site_1');
  assert.equal(parsed.password, "l0cal'pw");
  assert.equal(parsed.dbHost, '127.0.0.1:3310');
  assert.equal(parsed.tablePrefix, 'wpab_');
  assert.match(local, /'FORCE_SSL_ADMIN', false/);
  assert.match(local, /'WP_MEMORY_LIMIT', '256M'/);
  assert.match(local, /'WP_HOME', 'http:\/\/localhost:8012'/);
  assert.ok(local.indexOf("'WP_HOME'") < local.indexOf("That's all"), 'new settings go above the stop-editing line');
  assert.equal(local.includes('acct_wp123'), false);
});

test('URL rewrites cover plain, JSON-escaped, and protocol-relative forms', () => {
  const rewrite = buildUrlRewrite({ from: 'https://example.com/project1/', to: 'http://localhost:8012', matchWww: true });
  const source = [
    'https://example.com/project1/about/',
    'http://example.com/project1',
    '//www.example.com/project1/img.jpg',
    'https:\\/\\/example.com\\/project1\\/x',
    'https://example.com/project10/',
    'https://example.com/project1-old/',
    'https://example.com.au/project1/',
    'https://example.com:8443/project1/'
  ].join(' ');
  const result = applyUrlRewrite(source, rewrite).split(' ');
  assert.deepEqual(result, [
    'http://localhost:8012/about/',
    'http://localhost:8012',
    'http://localhost:8012/img.jpg',
    'http:\\/\\/localhost:8012\\/x',
    'https://example.com/project10/',
    'https://example.com/project1-old/',
    'https://example.com.au/project1/',
    'https://example.com:8443/project1/'
  ]);
});

test('URL rewrites back to the server restore the subfolder path', () => {
  const rewrite = buildUrlRewrite({ from: 'http://localhost:8012', to: 'https://example.com/project1' });
  assert.equal(applyUrlRewrite('http://localhost:8012/a http://localhost:80123/b', rewrite), 'https://example.com/project1/a http://localhost:80123/b');
  assert.throws(() => buildUrlRewrite({ from: 'ftp://x', to: 'http://y' }), /http/);
});

test('MariaDB dumps become MySQL-compatible without touching row data', async () => {
  const dump = [
    '/*M!999999\\- enable the sandbox mode */ ',
    'CREATE TABLE `wp_x` (',
    '  `a` text CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;',
    "INSERT INTO `wp_x` VALUES ('mentions utf8mb4_uca1400_ai_ci in content');",
    ''
  ].join('\n');
  const output = await text(Readable.from([Buffer.from(dump.slice(0, 37)), Buffer.from(dump.slice(37))]).pipe(new MysqlCompatTransform()));
  assert.equal(output.includes('sandbox'), false);
  assert.match(output, /COLLATE utf8mb4_unicode_520_ci\n/);
  assert.match(output, /COLLATE=utf8mb4_unicode_520_ci;/);
  assert.match(output, /mentions utf8mb4_uca1400_ai_ci in content/, 'row data is passed through byte-for-byte');
});

test('remote paths stay inside the account home and its scanned folders', () => {
  assert.equal(normalizeRemotePath('./public_html//project1/'), 'public_html/project1');
  assert.throws(() => normalizeRemotePath('/home/other/public_html'), /relative/);
  assert.throws(() => normalizeRemotePath('public_html/../../etc'), /\.\./);
  assert.equal(remoteProjectKey('public_html/project 1'), 'public_html_project_1');
  const account = buildAccount({ host: 'server.example.com', username: 'acct', webRoots: 'public_html, example2.com' });
  assert.equal(assertPathInAccount(account, 'example2.com'), 'example2.com');
  assert.throws(() => assertPathInAccount(account, 'mail/inbox'), /outside the folders/);
});

test('shell quoting survives quotes, spaces, and dollar signs', () => {
  assert.equal(shellQuote(`a'b $c "d"`), `'a'\\''b $c "d"'`);
  assert.throws(() => shellQuote('a\0b'), /NUL/);
});

test('accounts keep their id and trusted key unless the server changes', () => {
  const first = buildAccount({ label: 'Main', host: 'https://server.example.com:2083/', username: 'acct', port: '22' });
  assert.equal(first.host, 'server.example.com');
  assert.deepEqual(first.webRoots, ['public_html']);
  first.hostKeyFingerprint = 'SHA256:abc';
  const same = buildAccount({ id: first.id, host: 'server.example.com', username: 'acct', port: 22 }, [first]);
  assert.equal(same.credentialId, first.credentialId);
  assert.equal(same.hostKeyFingerprint, 'SHA256:abc');
  const moved = buildAccount({ id: first.id, host: 'server2.example.com', username: 'acct' }, [first]);
  assert.equal(moved.hostKeyFingerprint, null);
  assert.throws(() => buildAccount({ host: 'x.com', username: 'a', authType: 'key' }), /private key/);
  assert.equal(findAccountForLink([first], { accountId: 'gone', host: 'server.example.com', username: 'acct' }), first);
});

test('drift detection names what changed on the live site', () => {
  const baseline = { posts: { count: 10, lastModified: '2026-09-01 10:00:00' }, comments: { count: 3, lastDate: 'x' }, users: 2 };
  assert.deepEqual(describeDrift(baseline, { ...baseline }), []);
  const drift = describeDrift(baseline, { posts: { count: 11, lastModified: '2026-09-30 09:00:00' }, comments: baseline.comments, users: 3 });
  assert.equal(drift.length, 2);
  assert.match(drift[0], /10 → 11/);
  assert.equal(describeDrift(null, baseline).length, 1);
});

test('the session pool runs one operation per account at a time and reconnects', async () => {
  const events = [];
  let opened = 0;
  const pool = new SessionPool({
    idleMs: 10,
    openSession: async (account) => {
      opened += 1;
      return { isOpen: true, account, close() { this.isOpen = false; } };
    }
  });
  const slow = (label) => async () => {
    events.push(`${label}:start`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push(`${label}:end`);
  };
  await Promise.all([pool.run({ id: 'a' }, slow('a1')), pool.run({ id: 'a' }, slow('a2')), pool.run({ id: 'b' }, slow('b1'))]);
  assert.ok(events.indexOf('a1:end') < events.indexOf('a2:start'), 'same account is serialized');
  assert.ok(events.indexOf('b1:start') < events.indexOf('a1:end'), 'other accounts run in parallel');
  assert.equal(opened, 2);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await pool.run({ id: 'a' }, async () => {});
  assert.equal(opened, 3, 'idle sessions are closed and reopened on demand');
  pool.closeAll();
});
