// Helpers for integration tests that run real local WordPress sites.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

function createTestSafeStorage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const iv = value.subarray(0, 12);
      const tag = value.subarray(12, 28);
      const encrypted = value.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    }
  };
}

function requestOnce(url, { method = 'GET', form, headers = {} } = {}) {
  const body = form ? new URLSearchParams(form).toString() : null;
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method,
      timeout: 60000,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}) }
    }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body: text }));
    });
    request.once('error', reject);
    request.once('timeout', () => { request.destroy(); reject(new Error('Local site request timed out.')); });
    if (body) request.write(body);
    request.end();
  });
}

async function installWordPress(siteUrl) {
  const password = crypto.randomBytes(12).toString('hex');
  const result = await requestOnce(`${siteUrl}/wp-admin/install.php?step=2`, {
    method: 'POST',
    form: {
      weblog_title: 'Brain Press test', user_name: 'admin', admin_password: password, admin_password2: password,
      pw_weak: '1', admin_email: 'admin@example.invalid', blog_public: '0', language: ''
    }
  });
  assert.equal(result.statusCode, 200);
  assert.match(result.body, /Success!|has been installed/i);
}

function get(url, redirects = 0) {
  if (redirects > 5) return Promise.reject(new Error('Local WordPress redirected too many times.'));
  return new Promise((resolve, reject) => {
    // The first page of a freshly started site boots PHP and connects to
    // MariaDB, which on a busy machine takes well over fifteen seconds. This is
    // only the test's patience; the app itself sets no such limit.
    const request = http.get(url, { timeout: 60000 }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        const next = new URL(response.headers.location, url);
        const current = new URL(url);
        if (next.hostname !== 'localhost' || next.port !== current.port) {
          response.resume();
          resolve({ statusCode: response.statusCode, headers: response.headers, body: '' });
          return;
        }
        response.resume();
        resolve(get(next.toString(), redirects + 1));
        return;
      }
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body }));
    });
    request.once('error', reject);
    request.once('timeout', () => { request.destroy(); reject(new Error('Local site request timed out.')); });
  });
}

module.exports = { createTestSafeStorage, get, installWordPress, requestOnce };
