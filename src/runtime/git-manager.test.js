const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeRemoteUrl } = require('./git-manager');

test('Git remote validation accepts common HTTPS and SSH formats', () => {
  assert.equal(normalizeRemoteUrl('https://github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
  assert.equal(normalizeRemoteUrl('git@github.com:owner/repo.git'), 'git@github.com:owner/repo.git');
  assert.equal(normalizeRemoteUrl('ssh://git@github.com/owner/repo.git'), 'ssh://git@github.com/owner/repo.git');
  assert.equal(normalizeRemoteUrl('github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
  assert.equal(normalizeRemoteUrl('git clone https://github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
  assert.equal(normalizeRemoteUrl('"https://github.com/owner/repo.git"'), 'https://github.com/owner/repo.git');
});

test('Git remote validation rejects unsupported protocols and embedded HTTPS secrets', () => {
  assert.throws(() => normalizeRemoteUrl('http://github.com/owner/repo.git'), /HTTPS URL/);
  assert.throws(() => normalizeRemoteUrl('ftp://github.com/owner/repo.git'), /HTTPS URL/);
  assert.throws(() => normalizeRemoteUrl('https://user:token@github.com/owner/repo.git'), /Do not include passwords/);
  assert.throws(() => normalizeRemoteUrl(''), /Enter a Git remote URL/);
  assert.throws(() => normalizeRemoteUrl('not a remote'), /HTTPS URL/);
});