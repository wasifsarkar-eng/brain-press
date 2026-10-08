const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { text } = require('node:stream/consumers');
const test = require('node:test');
const { assertPathInAccount, buildAccount, findAccountForLink } = require('./accounts');
const { SessionPool } = require('./session-pool');
const { normalizeRemotePath, remoteProjectKey, shellQuote } = require('./shell');
const { MysqlCompatTransform, serverTableNamer } = require('./sql-compat');
const { databaseNameFor, describeDrift, parseDomainRoots, suggestLiveUrl } = require('./sync-manager');
const { applyUrlRewrite, buildUrlRewrite } = require('./url-rewrite');
const { adaptWpConfigForLocal, adaptWpConfigForServer, parseDbHost, parseWpConfig, wordpressHtaccess } = require('./wp-config');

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

test('a published wp-config uses the cPanel database, live URL, and new salts', () => {
  const local = `<?php
define( 'DB_NAME', 'brainpress_x' );
define( 'DB_USER', 'brainpress_x' );
define( 'DB_PASSWORD', 'local' );
define( 'DB_HOST', '127.0.0.1:3306' );
define( 'AUTH_KEY', 'local-auth-key' );
$table_prefix = 'wp_';
define( 'WP_HOME', 'http://localhost:8012' );
define( 'WP_DEBUG', true );
require_once ABSPATH . 'wp-settings.php';
`;
  const salts = Array.from({ length: 8 }, (_value, index) => `salt-${index}`);
  const server = adaptWpConfigForServer(local, { database: 'acct_x', user: 'acct_x', password: "p'w", url: 'https://example.com/x', salts });
  const parsed = parseWpConfig(server);
  assert.equal(parsed.database, 'acct_x');
  assert.equal(parsed.password, "p'w");
  assert.equal(parsed.dbHost, 'localhost');
  assert.match(server, /'WP_HOME', 'https:\/\/example\.com\/x'/);
  assert.match(server, /'WP_SITEURL', 'https:\/\/example\.com\/x'/);
  assert.match(server, /'WP_DEBUG', false/);
  assert.match(server, /'AUTH_KEY', 'salt-0'/);
  assert.match(server, /'NONCE_SALT', 'salt-7'/);
  assert.equal(server.includes('local-auth-key') || server.includes('localhost:8012'), false);
  assert.throws(() => adaptWpConfigForServer(local, { database: 'a', user: 'a', password: 'a', url: 'https://x', salts: [] }), /salts/);
  assert.match(wordpressHtaccess('project1'), /RewriteBase \/project1\/\n[\s\S]*RewriteRule \. \/project1\/index\.php \[L\]/);
  assert.match(wordpressHtaccess(''), /RewriteBase \/\n/);
});

test('publish targets map folders to live URLs and safe database names', () => {
  const domains = parseDomainRoots({
    main_domain: { domain: 'Example.com', documentroot: '/home/acct/public_html' },
    sub_domains: [{ domain: 'shop.example.com', documentroot: '/home/acct/public_html/shop' }],
    addon_domains: [{ domain: 'other.org', documentroot: '/home/acct/other.org/' }, { domain: 'elsewhere.net', documentroot: '/var/www/x' }]
  }, '/home/acct');
  assert.deepEqual(domains.map((entry) => entry.domain).sort(), ['example.com', 'other.org', 'shop.example.com']);
  assert.equal(suggestLiveUrl(domains, 'public_html/new-site'), 'https://example.com/new-site');
  assert.equal(suggestLiveUrl(domains, 'public_html/shop/blog'), 'https://shop.example.com/blog', 'the closest document root wins');
  assert.equal(suggestLiveUrl(domains, 'other.org'), 'https://other.org');
  assert.equal(suggestLiveUrl(domains, 'mail'), null);
  const name = databaseNameFor({ slug: 'My Very-Long Site Name For Testing' }, { prefix: 'acct_', maxDatabase: 64, maxUser: 16 });
  assert.match(name, /^acct_[a-z0-9]+_[a-z0-9]{4}$/);
  assert.ok(name.length <= 16, name);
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
  assert.ok(output.startsWith("SET NAMES utf8mb4;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';"), 'zero-date defaults import under MySQL 8 strict mode');
});

test('pushed tables keep the server spelling of a mixed-case prefix', async () => {
  // Local MariaDB on Windows stores "uNdHR_" tables as "undhr_".
  const tableName = serverTableNamer('uNdHR_', ['uNdHR_posts', 'uNdHR_options', 'undhr_commentmeta', 'other_posts']);
  assert.equal(tableName('undhr_posts'), 'uNdHR_posts');
  assert.equal(tableName('undhr_commentmeta'), 'uNdHR_commentmeta', 'a stray lower-case copy on the server is not targeted');
  assert.equal(tableName('undhr_new_plugin_table'), 'uNdHR_new_plugin_table');
  assert.equal(tableName('unrelated'), 'unrelated');

  const binary = Buffer.from([0xff, 0xfe, 0x80]);
  const dump = Buffer.concat([Buffer.from([
    'DROP TABLE IF EXISTS `undhr_posts`;',
    'CREATE TABLE `undhr_posts` (',
    "  `post_date` datetime NOT NULL DEFAULT '0000-00-00 00:00:00',",
    '  `t` text COLLATE utf8mb4_uca1400_ai_ci',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;',
    'INSERT INTO `undhr_posts` (`t`) VALUES ',
    "('undhr_posts and utf8mb4_uca1400_ai_ci stay as written'),",
    "('"
  ].join('\n')), binary, Buffer.from("');\n")]);
  const chunks = [];
  for await (const chunk of Readable.from([dump.subarray(0, 50), dump.subarray(50)]).pipe(new MysqlCompatTransform({ tableName }))) chunks.push(chunk);
  const output = Buffer.concat(chunks);
  const textOutput = output.toString('latin1');
  assert.match(textOutput, /DROP TABLE IF EXISTS `uNdHR_posts`;/);
  assert.match(textOutput, /CREATE TABLE `uNdHR_posts` \(/);
  assert.match(textOutput, /INSERT INTO `uNdHR_posts` \(`t`\) VALUES/);
  assert.match(textOutput, /COLLATE utf8mb4_unicode_520_ci\n/);
  assert.match(textOutput, /\('undhr_posts and utf8mb4_uca1400_ai_ci stay as written'\)/, 'row lines are not rewritten');
  assert.ok(output.includes(binary), 'non-UTF-8 bytes in rows survive');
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
