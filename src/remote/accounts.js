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

// The public address of the no-SSH connector on the live site. https is required
// (http only for a local development server).
function normalizeConnectorUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Enter the connector address, such as https://yoursite.com/brainpress-connector.php.');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('The connector address is not a valid URL.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('The connector address must use https://.');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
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
  const ftpPort = validPort(form.ftpPort ?? form.port, 21);
  const connectorUrl = normalizeConnectorUrl(form.connectorUrl);

  const existing = existingAccounts.find((account) => account.id === form.id);
  const id = existing?.id || `acct-${crypto.randomBytes(6).toString('hex')}`;
  const credentialId = existing?.credentialId || `account-${id}`;
  return {
    id,
    type: 'connector',
    label: label || `${username}@${host} (live)`,
    host,
    ftpPort,
    ftpSecure: form.ftpSecure !== false,
    username,
    connectorUrl,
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
  if (accountType(account) !== 'connector') {
    throw new Error('A live target must be a connector (no-SSH) account.');
  }
  const normalizedPath = assertPathInAccount(account, remotePath);
  let url = '';
  const text = String(liveUrl ?? '').trim();
  if (text) {
    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      throw new Error('The live site URL is not valid.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('The live site URL must start with http:// or https://.');
    url = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  }
  return {
    transport: 'connector',
    accountId: account.id,
    host: account.host,
    username: account.username,
    path: normalizedPath,
    url
  };
}

module.exports = { DEFAULT_WEB_ROOTS, accountType, assertPathInAccount, buildAccount, buildLiveTarget, findAccountForLink, normalizeConnectorUrl, parseWebRoots, publicAccount };
