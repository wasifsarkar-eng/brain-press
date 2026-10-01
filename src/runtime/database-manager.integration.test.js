const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const test = require('node:test');
const { allocatePort } = require('./ports');
const { DatabaseManager } = require('./database-manager');

const execFileAsync = promisify(execFile);
const mariadbRoot = path.resolve(__dirname, '../../build/runtime/mariadb');
const runtimeAvailable = fs.existsSync(path.join(mariadbRoot, 'bin', 'mariadbd.exe'));

test('bundled MariaDB initializes, isolates a site user, and restarts cleanly', {
  skip: !runtimeAvailable && 'Windows MariaDB bundle has not been staged.',
  timeout: 120000
}, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press MariaDB integration '));
  const dataPath = path.join(tempRoot, 'database data');
  const logsPath = path.join(tempRoot, 'logs');
  const port = await allocatePort({ start: 3400, end: 3499 });
  const manager = new DatabaseManager({
    mariadbRoot,
    dataPath,
    logsPath,
    rootPassword: crypto.randomBytes(32).toString('hex'),
    port
  });
  context.after(async () => {
    await manager.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const initialized = await manager.initialize();
  assert.equal(initialized.created, true);
  await manager.start();
  const database = await manager.createSiteDatabase('integration-site', 'Integration Site');
  const client = path.join(mariadbRoot, 'bin', 'mariadb.exe');
  const args = [
    '--no-defaults', '--protocol=tcp', '--host=127.0.0.1', `--port=${port}`,
    `--user=${database.user}`, database.database, '--batch', '--skip-column-names',
    '-e', 'SELECT DATABASE();'
  ];
  const access = await execFileAsync(client, args, {
    cwd: mariadbRoot,
    env: { ...process.env, MYSQL_PWD: database.password },
    windowsHide: true,
    timeout: 10000
  });
  assert.equal(access.stdout.trim(), database.database);
  await assert.rejects(execFileAsync(client, [
    '--no-defaults', '--protocol=tcp', '--host=127.0.0.1', `--port=${port}`,
    `--user=${database.user}`, '--batch', '-e', 'CREATE DATABASE should_not_be_allowed;'
  ], {
    cwd: mariadbRoot,
    env: { ...process.env, MYSQL_PWD: database.password },
    windowsHide: true,
    timeout: 10000
  }));

  const stopped = await manager.stop();
  assert.equal(stopped.stopped, true);
  assert.equal((await manager.start()).running, true);
  await manager.dropSiteDatabase(database.database, database.user);
});