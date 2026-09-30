const crypto = require('node:crypto');

function text(value, fallback = '') {
  return String(value ?? '').trim() || fallback;
}

function port(value, fallback) {
  const parsed = Number(value || fallback);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) throw new Error('Connection ports must be between 1 and 65535.');
  return parsed;
}

function newCredentialId(prefix) {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

// Builds stored connection metadata from the form. Re-saving a connection keeps
// its credential IDs so previously stored secrets stay attached to it.
function buildConnection(raw = {}, existingConnections = []) {
  const name = text(raw.name, 'staging-main').slice(0, 40);
  const existing = existingConnections.find((entry) => entry.id === name);
  const protocol = text(raw.cpanelProtocol, 'https').toLowerCase();
  if (!['https', 'http'].includes(protocol)) throw new Error('cPanel protocol must be https or http.');

  const connection = {
    id: name,
    name,
    cpanel: {
      host: text(raw.cpanelHost),
      username: text(raw.cpanelUser),
      protocol,
      port: port(raw.cpanelPort, 2083),
      credentialId: existing?.cpanel?.credentialId || newCredentialId('cpanel')
    },
    ssh: {
      host: text(raw.sshHost),
      username: text(raw.sshUser),
      port: port(raw.sshPort, 22),
      privateKeyPath: text(raw.sshKeyPath),
      credentialId: existing?.ssh?.credentialId || newCredentialId('ssh')
    },
    remotePath: text(raw.remotePath),
    wpCliPath: text(raw.wpCliPath),
    lastValidatedAt: null
  };

  if (!connection.cpanel.host || !connection.cpanel.username || !connection.ssh.host || !connection.ssh.username) {
    throw new Error('Enter your cPanel host, cPanel username, SSH host, and SSH username before saving the connection.');
  }
  return connection;
}

module.exports = { buildConnection };
