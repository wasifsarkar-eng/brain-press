const assert = require('node:assert/strict');
const test = require('node:test');
const { siteDatabaseInfo, validateIdentifier } = require('./database-manager');

test('site database credentials are unique and safe for SQL identifiers', () => {
  const first = siteDatabaseInfo('site-1', 'My First Site!');
  const second = siteDatabaseInfo('site-2', 'My First Site!');

  assert.match(first.database, /^brainpress_my_first_site_[a-f0-9]{8}$/);
  assert.equal(first.database, first.user);
  assert.notEqual(first.database, second.database);
  assert.match(first.password, /^[a-f0-9]{64}$/);
});

test('database identifiers reject SQL metacharacters', () => {
  assert.equal(validateIdentifier('brainpress_site_123'), 'brainpress_site_123');
  assert.throws(() => validateIdentifier('site` DROP DATABASE mysql'), /Invalid database identifier/);
  assert.throws(() => validateIdentifier(''), /Invalid database identifier/);
});