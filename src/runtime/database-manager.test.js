const assert = require('node:assert/strict');
const test = require('node:test');
const { siteDatabaseInfo, validateIdentifier } = require('./database-manager');

test('site database credentials are unique and safe for SQL identifiers', () => {
  const first = siteDatabaseInfo('site-1', 'My First Site!');
  const second = siteDatabaseInfo('site-2', 'My First Site!');

  assert.match(first.database, /^brainpress_my_first_site_[a-f0-9]{8}$/);
  assert.equal(first.database, first.user);
  assert.notEqual(first.database, second.database);
  assert.match(first.password, /^[a-f0-9]{64}$/);
});

test('database identifiers reject SQL metacharacters', () => {
  assert.equal(validateIdentifier('brainpress_site_123'), 'brainpress_site_123');
  assert.throws(() => validateIdentifier('site` DROP DATABASE mysql'), /Invalid database identifier/);
  assert.throws(() => validateIdentifier(''), /Invalid database identifier/);
});
// Status is asked for after every action, and confirming it costs a client
// process, so a recent answer for the same server is reused.
test('database status is confirmed once, then reused until the server changes', async () => {
  const os = require('node:os');
  const path = require('node:path');
  const { DatabaseManager } = require('./database-manager');
  const dir = os.tmpdir();
  const manager = new DatabaseManager({
    mariadbRoot: dir, dataPath: dir, logsPath: dir, rootPassword: 'x', port: 3306
  });

  let queries = 0;
  manager.executeSql = async () => { queries += 1; return '11.8.0'; };
  manager.server = { pid: 101, exitCode: null };

  const first = await manager.getStatus();
  assert.equal(first.running, true);
  assert.equal(first.version, '11.8.0');
  await manager.getStatus();
  await manager.getStatus();
  assert.equal(queries, 1, 'the server is only queried once within the cache window');

  // A restarted server (new pid) is confirmed again.
  manager.server = { pid: 202, exitCode: null };
  await manager.getStatus();
  assert.equal(queries, 2);

  // A stopped server reports stopped without any query, and clears the cache.
  manager.server = { pid: 202, exitCode: 0 };
  const stopped = await manager.getStatus();
  assert.equal(stopped.running, false);
  assert.equal(manager.statusCache, null);
  assert.equal(queries, 2);
});
