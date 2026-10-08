const assert = require('node:assert/strict');
const test = require('node:test');
const { accountsForControl, sitesForControl } = require('./device-info');

test('account inventory reports hosts and users but never secrets', () => {
  const [a] = accountsForControl([{
    label: 'Main', host: 'server1.host.com', port: 2222, username: 'acme',
    authType: 'password', webRoots: ['public_html'],
    // secret-bearing fields that must NOT be carried through:
    credentialId: 'account-x', privateKeyPath: 'C:/keys/id_rsa', secret: 'hunter2'
  }]);
  assert.deepEqual(a, { label: 'Main', host: 'server1.host.com', port: 2222, username: 'acme', authType: 'password', webRoots: ['public_html'] });
  const serialized = JSON.stringify(accountsForControl([{ host: 'h', username: 'u', credentialId: 'c', secret: 's', privateKeyPath: 'p' }]));
  for (const leak of ['credentialId', 'secret', 'hunter2', 'privateKeyPath', 'id_rsa']) {
    assert.ok(!serialized.includes(leak), `must not leak ${leak}`);
  }
});

test('site inventory reports where a site came from, not its contents', () => {
  const [s] = sitesForControl([{
    name: 'Shop', slug: 'shop', running: true,
    remote: { host: 'server1.host.com', username: 'acme', path: 'public_html/shop', url: 'https://shop.com' }
  }]);
  assert.deepEqual(s, { name: 'Shop', running: true, host: 'server1.host.com', account: 'acme', remotePath: 'public_html/shop', liveUrl: 'https://shop.com' });
});

test('a local-only site reports empty remote fields', () => {
  const [s] = sitesForControl([{ name: 'Blank', running: false }]);
  assert.equal(s.host, '');
  assert.equal(s.account, '');
});
