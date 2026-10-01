const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { allocatePort, isPortAvailable } = require('./ports');
const { startProcess, stopProcess } = require('./process-runner');

const execFileAsync = promisify(execFile);
const REQUIRED_EXTENSIONS = [
  'curl', 'exif', 'fileinfo', 'gd', 'intl', 'mbstring', 'mysqli',
  'openssl', 'pdo_mysql', 'xml', 'zip'
];

class PhpManager {
  constructor({ phpRoot, phpIniPath, logsPath, logger, environment = {}, processFactory = startProcess }) {
    this.phpRoot = path.resolve(phpRoot);
    this.phpExecutable = path.join(this.phpRoot, 'php.exe');
    this.phpIniPath = path.resolve(phpIniPath);
    this.logsPath = path.resolve(logsPath);
    this.logger = logger;
    this.environment = environment;
    this.processFactory = processFactory;
    this.servers = new Map();
    this.starting = new Map();
  }

  async validatePhpRuntime() {
    if (!fs.existsSync(this.phpExecutable)) {
      return { valid: false, version: null, extensions: {}, error: 'Brain Press PHP runtime is missing.' };
    }

    try {
      const [versionResult, moduleResult] = await Promise.all([
        execFileAsync(this.phpExecutable, ['-c', this.phpIniPath, '-r', 'echo PHP_VERSION;'], {
          windowsHide: true, timeout: 10000, env: { ...process.env, ...this.environment }
        }),
        execFileAsync(this.phpExecutable, ['-c', this.phpIniPath, '-m'], {
          windowsHide: true, timeout: 10000, env: { ...process.env, ...this.environment }
        })
      ]);
      const version = versionResult.stdout.trim();
      const modules = new Set(moduleResult.stdout.split(/\r?\n/).map((name) => name.trim().toLowerCase()));
      const extensions = Object.fromEntries(REQUIRED_EXTENSIONS.map((name) => [name, modules.has(name)]));
      const missing = Object.entries(extensions).filter(([, loaded]) => !loaded).map(([name]) => name);
      const supportedVersion = /^8\.(?:3|4|5|6)\./.test(version);

      return {
        valid: supportedVersion && missing.length === 0,
        version,
        extensions,
        error: !supportedVersion
          ? `Brain Press requires PHP 8.3 or newer; found ${version || 'an unknown version'}.`
          : missing.length
            ? `Brain Press PHP is missing required extensions: ${missing.join(', ')}.`
            : null
      };
    } catch (error) {
      return {
        valid: false,
        version: null,
        extensions: Object.fromEntries(REQUIRED_EXTENSIONS.map((name) => [name, false])),
        error: `Brain Press PHP could not be started: ${error.message}`
      };
    }
  }

  async allocatePort(excluded = []) {
    return allocatePort({ start: 8010, end: 8999, excluded });
  }

  startSite(options) {
    const { siteId } = options;
    if (this.starting.has(siteId)) return this.starting.get(siteId);
    const pending = this.launchSite(options).finally(() => this.starting.delete(siteId));
    this.starting.set(siteId, pending);
    return pending;
  }

  async launchSite({ siteId, documentRoot, port, routerPath }) {
    if (this.servers.has(siteId) && this.servers.get(siteId).exitCode === null) {
      return { pid: this.servers.get(siteId).pid, port, alreadyRunning: true };
    }
    const siteRoot = path.resolve(documentRoot);
    if (!fs.statSync(siteRoot, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('The WordPress site directory could not be found.');
    }
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new RangeError('The site port is invalid.');
    }
    const runtime = await this.validatePhpRuntime();
    if (!runtime.valid) throw new Error(runtime.error);
    if (!await isPortAvailable(port)) throw new Error(`Port ${port} is already in use.`);

    const args = ['-c', this.phpIniPath, '-S', `127.0.0.1:${port}`, '-t', siteRoot];
    if (routerPath) {
      const resolvedRouter = path.resolve(routerPath);
      if (!fs.existsSync(resolvedRouter)) throw new Error('The WordPress request router is missing.');
      args.push(resolvedRouter);
    }
    const logPath = path.join(this.logsPath, `site-${siteId}.log`);
    const child = this.processFactory({
      executable: this.phpExecutable,
      args,
      cwd: siteRoot,
      logPath,
      env: this.environment,
      logger: this.logger,
      onExit: ({ code, signal }) => {
        // A newer server for the same site may already be registered.
        if (this.servers.get(siteId) === child) this.servers.delete(siteId);
        this.logger?.info('site-server-exited', { siteId, code, signal });
      }
    });
    this.servers.set(siteId, child);
    this.logger?.info('site-server-started', { siteId, port, pid: child.pid });
    return { pid: child.pid, port, alreadyRunning: false };
  }

  async stopSite(siteId) {
    const child = this.servers.get(siteId);
    if (!child) return { stopped: true, wasRunning: false };
    const stopped = await stopProcess(child);
    if (!stopped) throw new Error(`PHP server for site ${siteId} did not stop cleanly.`);
    if (this.servers.get(siteId) === child) this.servers.delete(siteId);
    return { stopped: true, wasRunning: true };
  }

  getSiteStatus(siteId) {
    const child = this.servers.get(siteId);
    return { running: Boolean(child && child.exitCode === null && child.signalCode === null), pid: child?.pid ?? null };
  }

  async stopAll() {
    const results = await Promise.allSettled([...this.servers.keys()].map((siteId) => this.stopSite(siteId)));
    return results;
  }
}

module.exports = { PhpManager, REQUIRED_EXTENSIONS };