const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { CPanelManager } = require('./cpanel-manager');

test('cPanel discovery indexes 500 lightweight sites without deep inspection', () => {
  const manager = new CPanelManager();
  const sites = manager.discoverSites(Array.from({ length: 600 }, (_, index) => ({
    directory: `/home/account/public_html/project${index + 1}`,
    domain: `https://project${index + 1}.example.com`
  })));

  assert.equal(sites.length, 500);
  assert.equal(sites[36].remotePath, '/home/account/public_html/project37');
  assert.equal(sites[36].lazy, true);
  assert.equal(sites[36].database, undefined);
  assert.equal(sites[36].domain, 'https://project37.example.com');
});

test('cPanel discovery does not invent domains or WordPress detection', () => {
  const [site] = new CPanelManager().discoverSites([{ directory: '/home/account/public_html/shop' }]);
  assert.equal(site.domain, null);
  assert.equal(site.wordPressDetected, false);
});

test('cPanel connect reports incomplete details and never claims verification', async () => {
  const manager = new CPanelManager();
  assert.equal((await manager.connect({})).ok, false);
  const result = await manager.connect({ host: 'cpanel.host.test', user: 'account' });
  assert.equal(result.ok, true);
  assert.equal(result.verified, false);
});

test('cPanel discovery uses cached metadata when no refresh entries are supplied', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pressdock-cpanel-'));
  const cachePath = path.join(directory, 'sites.json');
  const manager = new CPanelManager({ cachePath });
  const first = manager.discoverSites([{ directory: '/home/account/public_html/project37' }]);
  const second = manager.discoverSites([]);

  assert.deepEqual(second, first);
});

test('project inspection stays lazy and is limited to the selected site', () => {
  const manager = new CPanelManager();
  const inspected = manager.inspectProject({ id: 'project37', remotePath: '/home/account/public_html/project37' });

  assert.equal(inspected.id, 'project37');
  assert.equal(inspected.notes, 'Project inspection is lazy and project-scoped.');
  assert.equal(inspected.database, null);
});