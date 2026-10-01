const crypto = require('node:crypto');
const { normalizeRemotePath } = require('./shell');

const DEFAULT_WEB_ROOTS = ['public_html'];

function validPort(value, fallback) {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SSH ports must be whole numbers between 1 and 65535.');
  return port;
}

function parseWebRoots(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/);
  const roots = [...new Set(list.map((entry) => String(entry).trim()).filter(Boolean).map(normalizeRemotePath))];
  return roots.length ? roots : [...DEFAULT_WEB_ROOTS];
}

// Builds a cPanel account record from the form. Secrets are never stored on
// the record; they live in the encrypted credential store under credentialId.
// Re-saving keeps the id, credential reference, and trusted host key unless
// the server address changes, in which case the host key must be re-verified.
function buildAccount(form, existingAccounts = []) {
  const label = String(form.label ?? '').trim();
  const host = String(form.host ?? '').trim().replace(/^[a-z]+:\/\//i, '').replace(/[:/].*$/, '');
  const username = String(form.username ?? '').trim();
  if (!host) throw new Error('Enter the server name of the cPanel account, such as server123.yourhost.com.');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error('The server name can only contain letters, numbers, dots, and hyphens.');
  if (!username || !/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw new Error('Enter the cPanel username (letters, numbers, dots, underscores, or hyphens).');
  const port = validPort(form.port, 22);
  const authType = form.authType === 'key' ? 'key' : 'password';
  const privateKeyPath = authType === 'key' ? String(form.privateKeyPath ?? '').trim() : '';
  if (authType === 'key' && !privateKeyPath) throw new Error('Choose the SSH private key file for this account.');

  const existing = existingAccounts.find((account) => account.id === form.id);
  const id = existing?.id || `acct-${crypto.randomBytes(6).toString('hex')}`;
  const sameServer = existing && existing.host === host && existing.port === port;
  return {
    id,
    label: label || `${username}@${host}`,
    host,
    port,
    username,
    authType,
    privateKeyPath,
    webRoots: parseWebRoots(form.webRoots),
    credentialId: existing?.credentialId || `account-${id}`,
    hostKeyFingerprint: sameServer ? existing.hostKeyFingerprint || null : null,
    createdAt: existing?.createdAt || new Date().toISOString()
  };
}

function publicAccount(account) {
  const { credentialId, ...rest } = account;
  return rest;
}

// A site keeps its own copy of host and username so it can be re-linked if
// the workspace moves to another computer with a different account id.
function findAccountForLink(accounts, link) {
  if (!link) return null;
  return accounts.find((account) => account.id === link.accountId)
    || accounts.find((account) => account.host === link.host && account.username === link.username)
    || null;
}

function assertPathInAccount(account, remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  const allowed = account.webRoots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
  if (!allowed) throw new Error(`${normalized} is outside the folders Brain Press scans for this account (${account.webRoots.join(', ')}).`);
  return normalized;
}

module.exports = { DEFAULT_WEB_ROOTS, assertPathInAccount, buildAccount, findAccountForLink, parseWebRoots, publicAccount };
