const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  LOGIN_PLUGIN, LOGIN_PLUGIN_SOURCE, LOGIN_TOKEN, assertWordPressVersion, createLoginToken, isLocalOnlyFile, latestPerBranch
} = require('./site-tools');
const { USER_SETTINGS_MARKER, createSitePhpIni, userSettingsFrom } = require('./runtime-manager');
const { phpMinorFromHandler } = require('../remote/remote-scripts');

test('a login token is single-purpose: only its hash, user, and a short expiry are stored', (context) => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-login-'));
  context.after(() => fs.rmSync(site, { recursive: true, force: true }));
  const now = Date.parse('2026-10-01T10:00:00Z');
  const token = createLoginToken(site, 3, { now });
  assert.match(token, /^[a-f0-9]{64}$/);
  const record = JSON.parse(fs.readFileSync(path.join(site, 'wp-content', 'mu-plugins', LOGIN_TOKEN), 'utf8'));
  assert.deepEqual(Object.keys(record).sort(), ['expires', 'hash', 'user']);
  assert.equal(record.user, 3);
  assert.equal(record.hash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.equal(record.expires, now / 1000 + 60, 'valid for one minute');
  assert.ok(!fs.readFileSync(path.join(site, 'wp-content', 'mu-plugins', LOGIN_TOKEN), 'utf8').includes(token), 'the token itself is never written');
  assert.equal(fs.readFileSync(path.join(site, 'wp-content', 'mu-plugins', LOGIN_PLUGIN), 'utf8'), LOGIN_PLUGIN_SOURCE);
  // A second token replaces the first.
  const second = createLoginToken(site, 3, { now });
  assert.notEqual(second, token);
  assert.throws(() => createLoginToken(site, 0), /administrator/);
});

test('the login plugin deletes the token on first use and accepts only local requests', () => {
  assert.match(LOGIN_PLUGIN_SOURCE, /unlink\( \$file \)/);
  assert.match(LOGIN_PLUGIN_SOURCE, /hash_equals/);
  assert.match(LOGIN_PLUGIN_SOURCE, /'127\.0\.0\.1', '::1'/);
  assert.match(LOGIN_PLUGIN_SOURCE, /user_can\( \$user, 'manage_options' \)/);
  assert.doesNotMatch(LOGIN_PLUGIN_SOURCE, /password/i);
});

test('login files are recognised as local-only for pushes', () => {
  assert.equal(isLocalOnlyFile('wp-content/mu-plugins/brainpress-login.php'), true);
  assert.equal(isLocalOnlyFile('./wp-content/mu-plugins/.brainpress-login.json'), true);
  assert.equal(isLocalOnlyFile('wp-content/mu-plugins/other.php'), false);
  assert.equal(isLocalOnlyFile('wp-content/plugins/brainpress-login.php'), false);
});

test('WordPress releases are listed as the newest of each branch', () => {
  const releases = latestPerBranch({
    '6.7': 'insecure', '6.7.1': 'outdated', '6.7.2': 'outdated', '6.8': 'outdated', '6.8.3': 'outdated',
    '7.0.1': 'outdated', '7.1.2': 'latest', '7.1.1': 'outdated', '6.10': 'outdated', 'nightly': 'x'
  });
  assert.deepEqual(releases.map((entry) => entry.version), ['7.1.2', '7.0.1', '6.10', '6.8.3', '6.7.2']);
  assert.equal(releases[0].status, 'latest');
  assert.equal(assertWordPressVersion(' 6.8.3 '), '6.8.3');
  assert.throws(() => assertWordPressVersion('latest; rm -rf'), /version/);
});

test('the live server PHP is read from cPanel handler names', () => {
  assert.equal(phpMinorFromHandler('ea-php81'), '8.1');
  assert.equal(phpMinorFromHandler('ea-php74'), '7.4');
  assert.equal(phpMinorFromHandler('alt-php83'), '8.3');
  assert.equal(phpMinorFromHandler(''), null);
});

test('a site php.ini keeps the user section when Brain Press rewrites it', () => {
  const first = createSitePhpIni({ extensionPath: 'C:/php-8.1/ext', logPath: 'C:/logs/a.log', tempPath: 'C:/tmp', userSettings: 'memory_limit=512M\r\n' });
  assert.ok(first.indexOf(USER_SETTINGS_MARKER) > first.indexOf('memory_limit=256M'), 'user lines come after the defaults, so they win');
  const second = createSitePhpIni({ extensionPath: 'C:/php-8.4/ext', logPath: 'C:/logs/a.log', tempPath: 'C:/tmp', userSettings: userSettingsFrom(first) });
  assert.match(second, /extension_dir="C:\/php-8\.4\/ext"/);
  assert.equal(userSettingsFrom(second), 'memory_limit=512M\r\n');
});
