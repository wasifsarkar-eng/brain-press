const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class CredentialStore {
  constructor({ safeStorage, filePath }) {
    this.safeStorage = safeStorage;
    this.filePath = path.resolve(filePath);
    this.entries = null;
  }

  assertEncryptionAvailable() {
    if (!this.safeStorage?.isEncryptionAvailable()) {
      throw new Error('Windows credential encryption is unavailable; Brain Press will not store database passwords in plaintext.');
    }
  }

  load() {
    if (this.entries) return this.entries;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
        throw new Error('Invalid encrypted credential store format.');
      }
      this.entries = parsed.entries;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.entries = {};
    }
    return this.entries;
  }

  get(key) {
    this.assertEncryptionAvailable();
    const encoded = this.load()[key];
    if (!encoded) return null;
    try {
      return this.safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    } catch {
      throw new Error(`Brain Press could not decrypt stored credential "${key}".`);
    }
  }

  set(key, value) {
    this.assertEncryptionAvailable();
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(key)) throw new Error('Invalid credential key.');
    if (typeof value !== 'string' || value.length < 1) throw new Error('Credential value cannot be empty.');
    const entries = this.load();
    entries[key] = this.safeStorage.encryptString(value).toString('base64');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify({ version: 1, entries }, null, 2), { mode: 0o600 });
    fs.renameSync(tempPath, this.filePath);
  }

  getOrCreate(key, createValue) {
    const current = this.get(key);
    if (current) return current;
    const next = createValue();
    this.set(key, next);
    return next;
  }

  delete(key) {
    this.assertEncryptionAvailable();
    const entries = this.load();
    if (!Object.hasOwn(entries, key)) return false;
    delete entries[key];
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify({ version: 1, entries }, null, 2), { mode: 0o600 });
    return true;
  }
}

module.exports = { CredentialStore };