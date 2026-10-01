const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { resolveRuntimePaths } = require('./paths');

test('runtime and database storage are rooted in per-user app data', () => {
  const userDataPath = path.resolve('test-data', 'electron');
  const paths = resolveRuntimePaths(userDataPath);

  assert.equal(paths.root, path.join(userDataPath, 'BrainPress'));
  assert.equal(paths.php, path.join(paths.root, 'runtime', 'php'));
  assert.equal(paths.mariadb, path.join(paths.root, 'runtime', 'mariadb'));
  assert.equal(paths.database, path.join(paths.root, 'data', 'mariadb'));
  assert.equal(paths.wordpressCache, path.join(paths.root, 'runtime', 'wordpress'));
  assert.equal(paths.logs, path.join(paths.root, 'data', 'logs'));
});

test('runtime path resolution requires an explicit user data directory', () => {
  assert.throws(() => resolveRuntimePaths(''), TypeError);
  assert.throws(() => resolveRuntimePaths(null), TypeError);
});