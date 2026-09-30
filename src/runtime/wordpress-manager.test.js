const assert = require('node:assert/strict');
const test = require('node:test');
const { assertVersion } = require('./wordpress-manager');

test('WordPress version manager accepts stable numeric versions', () => {
  assert.equal(assertVersion('6.9.2'), '6.9.2');
  assert.equal(assertVersion('7.0'), '7.0');
});

test('WordPress version manager rejects untrusted version strings', () => {
  for (const version of ['latest', '../7.0', '7.0; DROP TABLE sites', '', null]) {
    assert.throws(() => assertVersion(version));
  }
});