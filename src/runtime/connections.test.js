const assert = require('node:assert/strict');
const test = require('node:test');
const { buildConnection } = require('./connections');

const form = {
  name: 'staging-main',
  cpanelHost: 'cpanel.host.test',
  cpanelUser: 'account',
  sshHost: 'ssh.host.test',
  sshUser: 'deploy'
};

test('re-saving a connection keeps its credential references', () => {
  const first = buildConnection(form, []);
  const second = buildConnection({ ...form, sshPort: '2222' }, [first]);

  assert.equal(second.cpanel.credentialId, first.cpanel.credentialId);
  assert.equal(second.ssh.credentialId, first.ssh.credentialId);
  assert.equal(second.ssh.port, 2222);
});

test('new connections receive distinct credential references', () => {
  const staging = buildConnection(form, []);
  const production = buildConnection({ ...form, name: 'production' }, [staging]);

  assert.notEqual(production.cpanel.credentialId, staging.cpanel.credentialId);
  assert.match(production.ssh.credentialId, /^ssh-[0-9a-f]{12}$/);
});

test('connections require hosts, usernames, and valid ports', () => {
  assert.throws(() => buildConnection({ ...form, sshHost: '' }), /SSH host/);
  assert.throws(() => buildConnection({ ...form, cpanelPort: '70000' }), /between 1 and 65535/);
  assert.throws(() => buildConnection({ ...form, cpanelProtocol: 'ftp' }), /https or http/);
});
