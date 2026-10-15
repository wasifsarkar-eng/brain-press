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

function cleanHost(value) {
  const host = String(value ?? '').trim().replace(/^[a-z]+:\/\//i, '').replace(/[:/].*$/, '');
  if (!host) throw new Error('Enter the server name of the cPanel account, such as server123.yourhost.com.');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error('The server name can only contain letters, numbers, dots, and hyphens.');
  return host;
}

function cleanUsername(value) {
  const username = String(value ?? '').trim();
  if (!username || !/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw new Error('Enter the username (letters, numbers, dots, underscores, or hyphens).');
  return username;
}

// Builds a cPanel account record from the form. Secrets are never stored on
// the record; they live in the encrypted credential store under credentialId.
// An account is either an SSH account (the default) or a no-SSH "connector"
// account that reaches a live site over FTPS plus the HTTPS connector.
function buildAccount(form, existingAccounts = []) {
  return (form.type === 'connector' ? buildConnectorAccount : buildSshAccount)(form, existingAccounts);
}

function buildSshAccount(form, existingAccounts = []) {
  const label = String(form.label ?? '').trim();
  const host = cleanHost(form.host);
  const username = cleanUsername(form.username);
  const port = validPort(form.port, 22);
  const authType = form.authType === 'key' ? 'key' : 'password';
  const privateKeyPath = authType === 'key' ? String(form.privateKeyPath ?? '').trim() : '';
  if (authType === 'key' && !privateKeyPath) throw new Error('Choose the SSH private key file for this account.');

  const existing = existingAccounts.find((account) => account.id === form.id);
  const id = existing?.id || `acct-${crypto.randomBytes(6).toString('hex')}`;
  const sameServer = existing && existing.host === host && existing.port === port;
  return {
    id,
    type: 'ssh',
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

// A no-SSH live target: files move over FTPS, and the HTTPS connector runs the
// database and file operations. The FTP password lives in the credential store
// under credentialId; the per-site connector secret under credentialId-connector.
function buildConnectorAccount(form, existingAccounts = []) {
  const label = String(form.label ?? '').trim();
  const host = cleanHost(form.host);
  const username = cleanUsername(form.username);
  const transfer = ['sftp', 'ftp', 'ftps'].includes(String(form.transfer)) ? String(form.transfer) : 'ftps';
  const ftpPort = validPort(form.ftpPort ?? form.port, transfer === 'sftp' ? 22 : 21);

  const existing = existingAccounts.find((account) => account.id === form.id);
  const id = existing?.id || `acct-${crypto.randomBytes(6).toString('hex')}`;
  const credentialId = existing?.credentialId || `account-${id}`;
  return {
    id,
    type: 'connector',
    label: label || `${username}@${host} (live)`,
    host,
    transfer,                    // 'sftp' (SSH), 'ftps', or 'ftp'
    ftpPort,
    ftpSecure: transfer !== 'ftp',
    username,
    webRoots: parseWebRoots(form.webRoots),
    credentialId,
    connectorSecretId: `${credentialId}-connector`,
    createdAt: existing?.createdAt || new Date().toISOString()
  };
}

function accountType(account) {
  return account?.type === 'connector' ? 'connector' : 'ssh';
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

// A link from a local site to a live (no-SSH, connector) target: which account,
// the folder on that server, and the live URL. The site keeps host and username
// too, so it re-links after the workspace moves to another computer.
function buildLiveTarget({ account, remotePath, liveUrl }) {
  if (!account) {
    throw new Error('Pick an account for the live target.');
  }
  const transport = accountType(account) === 'connector' ? 'connector' : 'ssh';
  const normalizedPath = assertPathInAccount(account, remotePath);
  // The live URL is required: it is also how the app reaches the connector
  // (over HTTPS) once it is uploaded into this folder.
  const text = String(liveUrl ?? '').trim();
  if (!text) throw new Error('Enter the live site URL, such as https://client-site.com.');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('The live site URL is not valid.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('The live site URL must start with http:// or https://.');
  const url = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  return {
    transport,
    accountId: account.id,
    host: account.host,
    username: account.username,
    path: normalizedPath,
    url
  };
}

module.exports = { DEFAULT_WEB_ROOTS, accountType, assertPathInAccount, buildAccount, buildLiveTarget, findAccountForLink, parseWebRoots, publicAccount };
