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
// A verified PHP build is remembered, because the app asks for this after every
// action and each check costs two php.exe launches.
test('a verified PHP runtime is checked once and then reused', async () => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-php-cache-'));
  const phpExe = path.join(dir, 'php.exe');
  const iniPath = path.join(dir, 'php.ini');
  fs.writeFileSync(phpExe, 'stub');
  fs.writeFileSync(iniPath, 'stub');

  const manager = new PhpManager({ phpRoot: dir, phpIniPath: iniPath, logsPath: dir });
  const good = { valid: true, version: '8.4.0', extensions: {}, error: null };
  let checks = 0;
  const key = manager.runtimeCheckKey(phpExe, iniPath);
  manager.runtimeChecks.set(key, good);
  // A cached answer is returned without touching the file system or a process.
  const original = manager.runtimeCheckKey.bind(manager);
  manager.runtimeCheckKey = (...args) => { checks += 1; return original(...args); };

  assert.deepEqual(await manager.validatePhpRuntime(), good);
  assert.deepEqual(await manager.validatePhpRuntime(), good);
  assert.equal(checks, 2, 'the key is computed per call, but the result is reused');

  // Rewriting the ini changes the key, so the build is checked again.
  fs.writeFileSync(iniPath, 'stub with more settings');
  assert.notEqual(manager.runtimeCheckKey(phpExe, iniPath), key);
});

test('a failing PHP runtime is not cached, so a fix is picked up', async () => {
  const manager = new PhpManager({
    phpRoot: path.join(os.tmpdir(), 'brainpress-missing-php-runtime'),
    phpIniPath: path.join(os.tmpdir(), 'php.ini'),
    logsPath: path.join(os.tmpdir(), 'brainpress-logs')
  });
  await manager.validatePhpRuntime();
  assert.equal(manager.runtimeChecks.size, 0);
});
