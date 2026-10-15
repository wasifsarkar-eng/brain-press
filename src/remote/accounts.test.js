const assert = require('node:assert/strict');
const test = require('node:test');
const { accountType, buildAccount, buildLiveTarget, publicAccount } = require('./accounts');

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

test('a connector account carries FTP settings, no SSH or URL fields', () => {
  const account = buildAccount({
    type: 'connector',
    label: 'Client live',
    host: 'ftp.client.com',
    username: 'clientftp',
    ftpPort: 21,
    webRoots: 'public_html'
  });
  assert.equal(account.type, 'connector');
  assert.equal(accountType(account), 'connector');
  assert.equal(account.host, 'ftp.client.com');
  assert.equal(account.ftpPort, 21);
  assert.equal(account.ftpSecure, true);
  assert.equal(account.connectorSecretId, `${account.credentialId}-connector`);
  assert.deepEqual(account.webRoots, ['public_html']);
  // No SSH-only fields, and no per-account URL (it comes from each live target).
  assert.equal(account.authType, undefined);
  assert.equal(account.hostKeyFingerprint, undefined);
  assert.equal(account.connectorUrl, undefined);
});

test('a connector account keeps its id and credential on re-save', () => {
  const first = buildAccount({ type: 'connector', host: 'ftp.client.com', username: 'u' });
  const again = buildAccount({ id: first.id, type: 'connector', host: 'ftp.client.com', username: 'u' }, [first]);
  assert.equal(again.id, first.id);
  assert.equal(again.credentialId, first.credentialId);
});

test('publicAccount still hides the credential id for both types', () => {
  const connector = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u' });
  assert.equal(publicAccount(connector).credentialId, undefined);
  assert.equal(publicAccount(connector).connectorSecretId, `${connector.credentialId}-connector`);
});

test('a live target links a site to a connector account, folder, and URL', () => {
  const account = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u', webRoots: 'public_html' });
  const link = buildLiveTarget({ account, remotePath: 'public_html/shop', liveUrl: 'https://shop.com/' });
  assert.deepEqual(link, {
    transport: 'connector', accountId: account.id, host: 'ftp.c.com', username: 'u',
    path: 'public_html/shop', url: 'https://shop.com'
  });
});

test('a live target can be an SSH account too, tagged with its transport', () => {
  const ssh = buildAccount({ host: 'dev.com', username: 'd', webRoots: 'public_html' });
  const link = buildLiveTarget({ account: ssh, remotePath: 'public_html/shop', liveUrl: 'https://shop.com' });
  assert.equal(link.transport, 'ssh');
  assert.equal(link.path, 'public_html/shop');
  assert.equal(link.url, 'https://shop.com');
});

test('a live target needs an in-root folder and a valid URL', () => {
  const connector = buildAccount({ type: 'connector', host: 'ftp.c.com', username: 'u', webRoots: 'public_html' });
  assert.throws(() => buildLiveTarget({ account: connector, remotePath: 'mail/x', liveUrl: 'https://x.com' }), /outside the folders/);
  assert.throws(() => buildLiveTarget({ account: connector, remotePath: 'public_html', liveUrl: '' }), /live site URL/);
  assert.throws(() => buildLiveTarget({ account: connector, remotePath: 'public_html', liveUrl: 'ftp://bad' }), /http/);
});

test('a connector account records its transfer method and matching default port', () => {
  const ftps = buildAccount({ type: 'connector', host: 'h', username: 'u' });
  assert.equal(ftps.transfer, 'ftps');
  assert.equal(ftps.ftpPort, 21);
  const sftp = buildAccount({ type: 'connector', host: 'h', username: 'u', transfer: 'sftp' });
  assert.equal(sftp.transfer, 'sftp');
  assert.equal(sftp.ftpPort, 22);
  const plain = buildAccount({ type: 'connector', host: 'h', username: 'u', transfer: 'ftp' });
  assert.equal(plain.transfer, 'ftp');
  assert.equal(plain.ftpSecure, false);
});
