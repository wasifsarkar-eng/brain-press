const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { resolveEntryPath } = require('./safe-zip');

test('ZIP paths resolve only to children of the extraction directory', () => {
  const root = path.resolve(os.tmpdir(), 'brainpress-zip-root');
  const resolved = resolveEntryPath(root, 'wordpress/wp-admin/index.php');
  assert.equal(resolved.destination, path.join(root, 'wordpress', 'wp-admin', 'index.php'));
  assert.equal(resolved.isDirectory, false);
});

test('ZIP paths reject traversal, absolute paths, drive paths, and backslashes', () => {
  const root = path.resolve(os.tmpdir(), 'brainpress-zip-root');
  for (const entry of ['../outside.txt', 'wordpress/../../outside.txt', '/absolute.txt', 'C:/outside.txt', 'folder\\outside.txt', 'folder/./outside.txt']) {
    assert.throws(() => resolveEntryPath(root, entry), /invalid path|absolute path|traversal/i, entry);
  }
});

test('ZIP directories are recognized without escaping the root', () => {
  const root = path.resolve(os.tmpdir(), 'brainpress-zip-root');
  assert.equal(resolveEntryPath(root, 'wordpress/wp-content/').isDirectory, true);
});