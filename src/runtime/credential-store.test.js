const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CredentialStore } = require('./credential-store');

function makeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value, 'utf8').map((byte) => byte ^ 0x5a),
    decryptString: (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a)).toString('utf8')
  };
}

test('credential store encrypts to disk and decrypts on retrieval', (context) => {
  const filePath = path.join(os.tmpdir(), `brainpress-secrets-${crypto.randomUUID()}`, 'credentials.json');
  context.after(() => fs.rmSync(path.dirname(filePath), { recursive: true, force: true }));
  const store = new CredentialStore({ safeStorage: makeSafeStorage(), filePath });

  store.set('db-site-one', 'a-private-database-password');
  assert.equal(store.get('db-site-one'), 'a-private-database-password');
  assert.doesNotMatch(fs.readFileSync(filePath, 'utf8'), /a-private-database-password/);
});

test('credential store refuses to persist plaintext if encryption is unavailable', () => {
  const store = new CredentialStore({ safeStorage: { isEncryptionAvailable: () => false }, filePath: path.join(os.tmpdir(), 'unused-brainpress-secrets.json') });
  assert.throws(() => store.set('db-site-one', 'password'), /will not store database passwords in plaintext/);
});