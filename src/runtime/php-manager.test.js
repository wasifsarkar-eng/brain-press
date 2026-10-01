const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { PhpManager, REQUIRED_EXTENSIONS } = require('./php-manager');

test('missing PHP runtime returns structured diagnostics without PATH fallback', async () => {
  const manager = new PhpManager({
    phpRoot: path.join(os.tmpdir(), 'brainpress-missing-php-runtime'),
    phpIniPath: path.join(os.tmpdir(), 'php.ini'),
    logsPath: path.join(os.tmpdir(), 'brainpress-logs')
  });

  const result = await manager.validatePhpRuntime();
  assert.equal(result.valid, false);
  assert.equal(result.version, null);
  assert.match(result.error, /Brain Press PHP runtime is missing/);
  assert.deepEqual(Object.keys(result.extensions), []);
});

test('required PHP extensions include database and WordPress media support', () => {
  assert.ok(REQUIRED_EXTENSIONS.includes('mysqli'));
  assert.ok(REQUIRED_EXTENSIONS.includes('pdo_mysql'));
  assert.ok(REQUIRED_EXTENSIONS.includes('gd'));
  assert.ok(REQUIRED_EXTENSIONS.includes('curl'));
  assert.ok(REQUIRED_EXTENSIONS.includes('mbstring'));
});