const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { allocatePort, isPortAvailable } = require('./ports');
const { startProcess, stopProcess, waitForExit } = require('./process-runner');

const execFileAsync = promisify(require('node:child_process').execFile);

function siteDatabaseInfo(siteId, siteName) {
  const cleanName = String(siteName).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 35);
  if (!cleanName) throw new Error('A valid site name is required for its database.');
  const suffix = crypto.createHash('sha256').update(String(siteId)).digest('hex').slice(0, 8);
  const database = `pressdock_${cleanName}_${suffix}`;
  return { database, user: database, password: crypto.randomBytes(32).toString('hex') };
}

function validateIdentifier(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(value)) {
    throw new Error('Invalid database identifier.');
  }
  return value;
}

class DatabaseManager {
  constructor({ mariadbRoot, dataPath, logsPath, rootPassword, port = null, onPortAllocated, logger, processFactory = startProcess }) {
    this.mariadbRoot = path.resolve(mariadbRoot);
    this.dataPath = path.resolve(dataPath);
    this.logsPath = path.resolve(logsPath);
    this.rootPassword = rootPassword;
    this.logger = logger;
    this.processFactory = processFactory;
    this.port = port;
    this.onPortAllocated = onPortAllocated;
    this.server = null;
    this.starting = null;
    this.initialized = false;
    this.tools = this.resolveTools();
  }

  resolveTools() {
    const bin = path.join(this.mariadbRoot, 'bin');
    const initializer = [path.join(bin, 'mariadb-install-db.exe'), path.join(bin, 'mysql_install_db.exe')]
      .find((candidate) => fs.existsSync(candidate));
    const client = [path.join(bin, 'mariadb.exe'), path.join(bin, 'mysql.exe')]
      .find((candidate) => fs.existsSync(candidate));
    return {
      initializer,
      client,
      server: path.join(bin, 'mariadbd.exe')
    };
  }

  async initialize() {
    if (!this.rootPassword) throw new Error('The local database credential is unavailable.');
    if (!this.tools.initializer || !this.tools.client || !fs.existsSync(this.tools.server)) {
      throw new Error('PressDock MariaDB runtime is missing or incomplete.');
    }
    fs.mkdirSync(this.dataPath, { recursive: true });
    const systemTables = path.join(this.dataPath, 'mysql');
    if (fs.existsSync(systemTables)) {
      this.initialized = true;
      return { initialized: true, created: false };
    }
    if (fs.readdirSync(this.dataPath).length > 0) {
      throw new Error('The MariaDB data directory is incomplete. Preserve it and review the runtime log before recovery.');
    }

    if (!this.port) {
      this.port = await allocatePort({ start: 3306, end: 3399 });
      this.onPortAllocated?.(this.port);
    }
    try {
      await execFileAsync(this.tools.initializer, [
        `--datadir=${this.dataPath}`,
        `--password=${this.rootPassword}`,
        `--port=${this.port}`
      ], { cwd: this.mariadbRoot, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 });
      if (!fs.existsSync(systemTables)) throw new Error('MariaDB initialization did not create its system tables.');
      this.initialized = true;
      this.logger?.info('database-initialized', { dataPath: this.dataPath, port: this.port });
      return { initialized: true, created: true };
    } catch (error) {
      const detail = error.stderr || error.stdout || error.message;
      this.logger?.error('database-initialization-failed', { detail: String(detail) });
      throw new Error(`MariaDB could not initialize its local data directory: ${String(detail).trim()}`);
    }
  }

  start() {
    if (!this.starting) {
      this.starting = this.launch().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  async launch() {
    await this.initialize();
    if (this.server && this.server.exitCode === null) return this.getStatus();
    if (!await isPortAvailable(this.port)) await this.reclaimOrphanedServer();
    if (!await isPortAvailable(this.port)) {
      throw new Error(`MariaDB port ${this.port} is already in use. Close the conflicting service or choose another port.`);
    }

    this.server = this.processFactory({
      executable: this.tools.server,
      args: [
        `--defaults-file=${path.join(this.dataPath, 'my.ini')}`,
        `--basedir=${this.mariadbRoot}`,
        `--datadir=${this.dataPath}`,
        `--port=${this.port}`,
        '--bind-address=127.0.0.1',
        '--console'
      ],
      cwd: this.mariadbRoot,
      logPath: path.join(this.logsPath, 'mariadb.log'),
      onExit: ({ code, signal }) => {
        this.logger?.info('database-server-exited', { code, signal });
        this.server = null;
      }
    });
    try {
      await this.waitUntilReady();
    } catch (error) {
      await stopProcess(this.server);
      this.server = null;
      throw error;
    }
    this.logger?.info('database-server-started', { port: this.port, pid: this.server.pid });
    return this.getStatus();
  }

  // A server left behind by a crashed PressDock session keeps the port. Only a
  // server that accepts this installation's random root password is shut down.
  async reclaimOrphanedServer(timeoutMs = 15000) {
    try {
      await this.executeSql('SELECT 1;', { timeoutMs: 3000 });
    } catch {
      return false;
    }
    this.logger?.warn('database-orphan-found', { port: this.port });
    try {
      await this.executeSql('SHUTDOWN;');
    } catch {
      // MariaDB may close the client connection while acknowledging shutdown.
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await isPortAvailable(this.port)) {
        this.logger?.info('database-orphan-reclaimed', { port: this.port });
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return false;
  }

  async waitUntilReady(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.server && this.server.exitCode !== null) {
        throw new Error('MariaDB exited during startup. Review the MariaDB runtime log.');
      }
      try {
        await this.executeSql('SELECT 1;');
        return true;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    throw new Error(`MariaDB did not become ready on 127.0.0.1:${this.port}. Review the MariaDB runtime log.`);
  }

  executeSql(sql, { timeoutMs = 10000 } = {}) {
    if (!this.tools.client || !this.port) return Promise.reject(new Error('MariaDB is not initialized.'));
    return new Promise((resolve, reject) => {
      const child = spawn(this.tools.client, [
        '--no-defaults', '--protocol=tcp', '--host=127.0.0.1', `--port=${this.port}`,
        '--user=root', '--batch', '--skip-column-names'
      ], {
        cwd: this.mariadbRoot,
        env: { ...process.env, MYSQL_PWD: this.rootPassword },
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        child.kill();
        finish(new Error('MariaDB client timed out.'));
      }, timeoutMs);
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      child.once('error', (error) => finish(error));
      child.once('close', (code) => {
        if (code === 0) finish(null, stdout.trim());
        else finish(new Error(stderr.trim() || `MariaDB client exited with code ${code}.`));
      });
      child.stdin.end(sql);

      function finish(error, result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(result);
      }
    });
  }

  async createSiteDatabase(siteId, siteName) {
    if (!this.server || this.server.exitCode !== null) throw new Error('Start the local database before creating a site database.');
    const credentials = siteDatabaseInfo(siteId, siteName);
    const database = validateIdentifier(credentials.database);
    const user = validateIdentifier(credentials.user);
    await this.executeSql([
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
      `CREATE USER '${user}'@'127.0.0.1' IDENTIFIED BY '${credentials.password}';`,
      `GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${user}'@'127.0.0.1';`,
      'FLUSH PRIVILEGES;'
    ].join('\n'));
    this.logger?.info('site-database-created', { siteId, database, user });
    return { ...credentials, host: '127.0.0.1', port: this.port };
  }

  async dropSiteDatabase(databaseName, userName) {
    const database = validateIdentifier(databaseName);
    const user = validateIdentifier(userName);
    await this.executeSql([
      `DROP DATABASE IF EXISTS \`${database}\`;`,
      `DROP USER IF EXISTS '${user}'@'127.0.0.1';`,
      'FLUSH PRIVILEGES;'
    ].join('\n'));
  }

  async isPortReachable() {
    if (!this.port) return false;
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: this.port });
      socket.setTimeout(1000);
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
      socket.once('timeout', () => { socket.destroy(); resolve(false); });
    });
  }

  async getStatus() {
    if (!this.server || this.server.exitCode !== null) return { running: false, port: this.port, initialized: this.initialized };
    try {
      const version = await this.executeSql('SELECT VERSION();');
      return { running: true, port: this.port, version, pid: this.server.pid, initialized: this.initialized };
    } catch {
      return { running: false, port: this.port, initialized: this.initialized, error: 'MariaDB process is running but not accepting authenticated connections.' };
    }
  }

  async stop() {
    if (!this.server) return { stopped: true, wasRunning: false };
    const server = this.server;
    try {
      await this.executeSql('SHUTDOWN;');
    } catch {
      // MariaDB may close the client connection while acknowledging shutdown.
    }
    await waitForExit(server, 8000);
    if (server.exitCode === null) await stopProcess(server);
    this.server = null;
    return { stopped: true, wasRunning: true };
  }
}

module.exports = { DatabaseManager, siteDatabaseInfo, validateIdentifier };