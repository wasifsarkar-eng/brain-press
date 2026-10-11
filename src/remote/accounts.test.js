const assert = require('node:assert/strict');
const test = require('node:test');
const { accountType, buildAccount, buildLiveTarget, normalizeConnectorUrl, publicAccount } = require('./accounts');

test('an SSH account is the default and is tagged as such', () => {
  const account = buildAccount({ host: 'dev.example.com', username: 'devuser', port: 22 });
  assert.equal(account.type, 'ssh');
  assert.equal(accountType(account), 'ssh');
  assert.equal(account.host, 'dev.example.com');
  assert.ok(account.credentialId);
});

test('an account with no type field is treated as SSH', () => {
  assert.equal(accountType({ host: 'x' }), 'ssh');
  assert.equal(accountType(undefined), 'ssh');
});

test('a connector account carries FTP and connector settings, no SSH fields', () => {
  const account = buildAccount({
    type: 'connector',
    label: 'Client live',
    host: 'ftp.client.com',
    username: 'clientftp',
    ftpPort: 21,
    connectorUrl: 'https://client.com/brainpress-connector.php',
    webRoots: 'public_html'
  });
  assert.equal(account.type, 'connector');
  assert.equal(accountType(account), 'connector');
  assert.equal(account.host, 'ftp.client.com');
  assert.equal(account.ftpPort, 21);
  assert.equal(account.ftpSecure, true);
  assert.equal(account.connectorUrl, 'https://client.com/brainpress-connector.php');
  assert.equal(account.connectorSecretId, `${account.credentialId}-connector`);
  assert.deepEqual(account.webRoots, ['public_html']);
  // No SSH-only fields on a connector account.
  assert.equal(account.authType, undefined);
  assert.equal(account.hostKeyFingerprint, undefined);
});

test('a connector account keeps its id and credential on re-save', () => {
  const first = buildAccount({ type: 'connector', host: 'ftp.client.com', username: 'u', connectorUrl: 'https://client.com/c.php' });
  const again = buildAccount({ id: first.id, type: 'connector', host: 'ftp.client.com', username: 'u', connectorUrl: 'https://client.com/c.php' }, [first]);
  assert.equal(again.id, first.id);
  assert.equal(again.credentialId, first.credentialId);
});

test('the connector address must be a valid https URL', () => {
  assert.throws(() => normalizeConnectorUrl('not a url'), /valid URL/);
  assert.throws(() => normalizeConnectorUrl('http://client.com/c.php'), /https/);
  assert.equal(normalizeConnectorUrl('https://client.com/c.php/'), 'https://client.com/c.php');
  assert.equal(normalizeConnectorUrl('http://localhost:8080/c.php'), 'http://localhost:8080/c.php');
  assert.throws(() => buildAccount({ type: 'connector', host: 'ftp.client.com', username: 'u', connectorUrl: '' }), /connector address/);
});

test('publicAccount still hides the credential id for both types', () => {
  const connector = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u', connectorUrl: 'https://c.com/c.php' });
  assert.equal(publicAccount(connector).credentialId, undefined);
  assert.equal(publicAccount(connector).connectorSecretId, `${connector.credentialId}-connector`);
});

test('a live target links a site to a connector account, folder, and URL', () => {
  const account = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u', connectorUrl: 'https://c.com/c.php', webRoots: 'public_html' });
  const link = buildLiveTarget({ account, remotePath: 'public_html/shop', liveUrl: 'https://shop.com/' });
  assert.deepEqual(link, {
    transport: 'connector', accountId: account.id, host: 'ftp.c.com', username: 'u',
    path: 'public_html/shop', url: 'https://shop.com'
  });
});

test('a live target refuses an SSH account and an out-of-root folder', () => {
  const ssh = buildAccount({ host: 'dev.com', username: 'd' });
  assert.throws(() => buildLiveTarget({ account: ssh, remotePath: 'public_html' }), /connector/);
  const connector = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u', connectorUrl: 'https://c.com/c.php', webRoots: 'public_html' });
  assert.throws(() => buildLiveTarget({ account: connector, remotePath: 'mail/x' }), /outside the folders/);
  assert.throws(() => buildLiveTarget({ account: connector, remotePath: 'public_html', liveUrl: 'ftp://bad' }), /http/);
});
