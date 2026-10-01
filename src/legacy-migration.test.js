const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MARKER_FILE, migrateLegacyUserData } = require('./legacy-migration');

function makeLegacy(root) {
  const legacy = path.join(root, 'pressdock');
  const data = path.join(legacy, 'PressDock', 'data');
  fs.mkdirSync(path.join(data, 'mariadb', 'mysql'), { recursive: true });
  fs.mkdirSync(path.join(data, 'config'), { recursive: true });
  fs.mkdirSync(path.join(legacy, 'PressDock', 'cache', 'transfers'), { recursive: true });
  fs.mkdirSync(path.join(legacy, 'Code Cache'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'Local State'), '{"os_crypt":{"encrypted_key":"RFBBUEk="}}');
  fs.writeFileSync(path.join(legacy, 'pressdock.json'), JSON.stringify({ workspacePath: 'C:\\sites', accounts: [{ id: 'a1' }] }));
  fs.writeFileSync(path.join(data, 'config', 'credentials.json'), '{"version":1,"entries":{"mariadb-root":"x"}}');
  fs.writeFileSync(path.join(data, 'mariadb', 'my.ini'), `[mysqld]\ndatadir=${data.replace(/\\/g, '/')}/mariadb\nport=3306\n`);
  fs.writeFileSync(path.join(data, 'mariadb', 'mysql', 'db.frm'), 'table');
  fs.writeFileSync(path.join(legacy, 'PressDock', 'cache', 'transfers', 'big.tar.gz'), 'temporary');
  fs.writeFileSync(path.join(legacy, 'Code Cache', 'index'), 'cache');
  return legacy;
}

test('PressDock data is copied to the Brain Press folder with the encryption key and databases', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-migrate-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = makeLegacy(root);
  const target = path.join(root, 'Brain Press');

  const result = migrateLegacyUserData({ legacyPaths: [legacy], targetPath: target, findProcesses: () => [] });
  assert.equal(result.status, 'migrated');
  assert.equal(fs.readFileSync(path.join(target, 'Local State'), 'utf8'), fs.readFileSync(path.join(legacy, 'Local State'), 'utf8'), 'the safeStorage key travels with the data');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'brainpress.json'), 'utf8')).accounts, [{ id: 'a1' }]);
  assert.ok(fs.existsSync(path.join(target, 'BrainPress', 'data', 'config', 'credentials.json')));
  assert.ok(fs.existsSync(path.join(target, 'BrainPress', 'data', 'mariadb', 'mysql', 'db.frm')));
  const myIni = fs.readFileSync(path.join(target, 'BrainPress', 'data', 'mariadb', 'my.ini'), 'utf8');
  assert.match(myIni, new RegExp(`datadir=${path.join(target, 'BrainPress', 'data', 'mariadb').replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(fs.existsSync(path.join(target, 'BrainPress', 'cache')), false, 'temporary transfers are not copied');
  assert.equal(fs.existsSync(path.join(target, 'Code Cache')), false, 'Chromium caches are not copied');
  assert.ok(fs.existsSync(path.join(target, MARKER_FILE)));
  assert.ok(fs.existsSync(path.join(legacy, 'pressdock.json')), 'the PressDock folder is left in place');
  assert.ok(fs.existsSync(path.join(legacy, 'MOVED-TO-BRAIN-PRESS.txt')));

  // A second start does nothing, even though the old folder is still there.
  fs.writeFileSync(path.join(target, 'brainpress.json'), JSON.stringify({ accounts: [{ id: 'changed-later' }] }));
  assert.equal(migrateLegacyUserData({ legacyPaths: [legacy], targetPath: target, findProcesses: () => [] }).status, 'done');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'brainpress.json'), 'utf8')).accounts, [{ id: 'changed-later' }]);
});

test('nothing is copied while PressDock or its database is still running', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-migrate-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = makeLegacy(root);
  const target = path.join(root, 'Brain Press');
  const result = migrateLegacyUserData({
    legacyPaths: [legacy],
    targetPath: target,
    findProcesses: () => [{ name: 'mariadbd.exe', pid: 42, commandLine: `--datadir=${legacy}` }]
  });
  assert.equal(result.status, 'in-use');
  assert.equal(fs.existsSync(target), false);
});

test('an existing Brain Press installation or a fresh computer is left alone', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-migrate-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'Brain Press');
  assert.equal(migrateLegacyUserData({ legacyPaths: [path.join(root, 'missing')], targetPath: target, findProcesses: () => [] }).status, 'none');

  const legacy = makeLegacy(root);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'brainpress.json'), '{}');
  assert.equal(migrateLegacyUserData({ legacyPaths: [legacy], targetPath: target, findProcesses: () => [] }).status, 'skipped');
  assert.equal(fs.existsSync(path.join(target, 'BrainPress')), false);
});
