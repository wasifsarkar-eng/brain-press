const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { allocatePort, isPortAvailable } = require('./ports');
const { LOGIN_PLUGIN, LOGIN_TOKEN } = require('./site-tools');

const execFileAsync = promisify(execFile);
const SITE_CONFIG_FILE = 'brainpress.json';
// Written by PressDock, before the rename; renamed the first time a site is read.
const LEGACY_SITE_CONFIG_FILE = 'pressdock.json';
const ROUTER_FILE = '.brainpress-router.php';
const LEGACY_ROUTER_FILE = '.pressdock-router.php';
const SITE_PORT_RANGE = { start: 8010, end: 8999 };

// brainpress.json lives in a user workspace that may be synced or shared, so the
// URL handed to the OS shell is always rebuilt from the validated port.
function localSiteUrl(site) {
  const port = site?.port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The site port is invalid.');
  return `http://localhost:${port}`;
}

function hasGitRemote(folderPath) {
  try {
    return /^\s*\[remote\s+"[^"]+"\]/m.test(fs.readFileSync(path.join(folderPath, '.git', 'config'), 'utf8'));
  } catch {
    return false;
  }
}

function siteSlug(value) {
  const slug = String(value || '').normalize('NFKD').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  if (!slug || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    throw new Error('Site names must contain letters or numbers.');
  }
  return slug;
}

function phpString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function createWpConfig({ database, domain, tablePrefix, salts }) {
  const definitions = [
    ['DB_NAME', database.database || database.name], ['DB_USER', database.user],
    ['DB_PASSWORD', database.password], ['DB_HOST', `${database.host}:${database.port}`],
    ['DB_CHARSET', 'utf8mb4'], ['DB_COLLATE', '']
  ].map(([key, value]) => `define( '${key}', ${phpString(value)} );`).join('\n');
  const saltDefinitions = salts.map((salt, index) =>
    `define( '${['AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY', 'NONCE_KEY', 'AUTH_SALT', 'SECURE_AUTH_SALT', 'LOGGED_IN_SALT', 'NONCE_SALT'][index]}', ${phpString(salt)} );`
  ).join('\n');
  return `<?php
${definitions}
${saltDefinitions}
$table_prefix = ${phpString(tablePrefix)};
define( 'WP_HOME', ${phpString(domain)} );
define( 'WP_SITEURL', ${phpString(domain)} );
define( 'WP_DEBUG', true );
define( 'WP_DEBUG_LOG', true );
define( 'WP_DEBUG_DISPLAY', false );
if ( ! defined( 'ABSPATH' ) ) {
    define( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
`;
}

function makeSiteConfig({ id, name, slug, wordpressVersion, database, port, createdAt }) {
  return {
    schemaVersion: 1,
    id,
    name,
    slug,
    domain: `http://localhost:${port}`,
    phpVersion: '8.4',
    wordpressVersion,
    database: {
      name: database.database || database.name,
      user: database.user,
      host: database.host,
      port: database.port,
      credentialId: `site-${id}`,
      tablePrefix: 'wp_'
    },
    port,
    createdAt,
    runtime: { status: 'stopped' }
  };
}

// Files Brain Press writes into a site that only make sense on this computer.
const LOCAL_ONLY_IGNORES = [ROUTER_FILE, `wp-content/mu-plugins/${LOGIN_PLUGIN}`, `wp-content/mu-plugins/${LOGIN_TOKEN}`];

const GIT_IGNORE = [
  'wp-config.php',
  ...LOCAL_ONLY_IGNORES,
  '*.log',
  'wp-content/cache/',
  'wp-content/upgrade/',
  'wp-content/uploads/*',
  '!wp-content/uploads/.gitkeep',
  ''
].join('\n');

// Sites that enabled Git earlier (or under PressDock) learn newer local-only files.
function updateGitIgnore(ignorePath) {
  let current;
  try {
    current = fs.readFileSync(ignorePath, 'utf8');
  } catch {
    return false;
  }
  const lines = current.split(/\r?\n/);
  const missing = LOCAL_ONLY_IGNORES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return false;
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(ignorePath, `${current}${separator}${missing.join('\n')}\n`);
  return true;
}

function writeJsonAtomic(filePath, value) {
  const temp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, filePath);
}

class SiteManager {
  constructor({ runtime }) {
    this.runtime = runtime;
    this.running = new Map();
    this.queues = new Map();
    // Ports promised to sites that are still being created or pulled, which
    // have no brainpress.json yet.
    this.pendingPorts = new Set();
  }

  // Runs start/stop/restart for one site one at a time, so repeated clicks
  // cannot launch a second PHP server that loses track of the first.
  serialize(siteId, operation) {
    const previous = this.queues.get(siteId) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const settled = next.catch(() => {});
    this.queues.set(siteId, settled);
    settled.then(() => {
      if (this.queues.get(siteId) === settled) this.queues.delete(siteId);
    });
    return next;
  }

  assertWorkspace(workspacePath) {
    if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath)) {
      throw new Error('Choose an absolute local workspace folder first.');
    }
    const resolved = path.resolve(workspacePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error('The selected workspace folder is not available.');
    }
    return resolved;
  }

  // Claims a workspace folder, a port, and a dedicated local database for a new
  // site. The caller fills the folder (fresh WordPress or a cPanel pull) and
  // then calls finalize(), or discard() on failure.
  reserve({ workspacePath, name }) {
    return this.serialize('__reserve__', async () => {
      await this.runtime.initialize();
      const workspace = this.assertWorkspace(workspacePath);
      const displayName = String(name || '').trim();
      const slug = siteSlug(displayName);
      const folderPath = path.resolve(workspace, slug);
      const relative = path.relative(workspace, folderPath);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('The site path is outside the selected workspace.');
      if (fs.existsSync(folderPath)) throw new Error(`A folder named "${slug}" already exists in this workspace. Choose another local name.`);

      fs.mkdirSync(folderPath, { recursive: false });
      const reservation = { id: crypto.randomUUID(), name: displayName, slug, folderPath, port: null, credentials: null };
      try {
        await this.runtime.database.start();
        // Stopped sites keep their saved port, so it must not be handed out again.
        const reserved = [...this.list(workspace).map((site) => site.port), ...this.pendingPorts];
        reservation.port = await allocatePort({ ...SITE_PORT_RANGE, excluded: reserved });
        this.pendingPorts.add(reservation.port);
        reservation.credentials = await this.runtime.database.createSiteDatabase(reservation.id, displayName);
        this.runtime.credentialStore.set(`site-${reservation.id}`, reservation.credentials.password);
        reservation.url = localSiteUrl(reservation);
        return reservation;
      } catch (error) {
        await this.discard(reservation);
        throw error;
      }
    });
  }

  async discard(reservation) {
    if (reservation.port) this.pendingPorts.delete(reservation.port);
    const credentials = reservation.credentials;
    if (credentials?.database) {
      try { await this.runtime.database.dropSiteDatabase(credentials.database, credentials.user); } catch {}
    }
    try { this.runtime.credentialStore.delete(`site-${reservation.id}`); } catch {}
    fs.rmSync(reservation.folderPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }

  finalize(reservation, { wordpressVersion, tablePrefix = 'wp_', remote = null, phpVersion = null }) {
    const site = makeSiteConfig({
      id: reservation.id,
      name: reservation.name,
      slug: reservation.slug,
      wordpressVersion,
      database: reservation.credentials,
      port: reservation.port,
      createdAt: new Date().toISOString()
    });
    site.database.tablePrefix = tablePrefix;
    const bundled = phpVersion && this.runtime.resolvePhpRuntime?.(phpVersion);
    site.phpVersion = bundled?.minor || this.runtime.defaultPhpRuntime?.()?.minor || site.phpVersion;
    if (remote) site.remote = remote;
    fs.writeFileSync(path.join(reservation.folderPath, SITE_CONFIG_FILE), `${JSON.stringify(site, null, 2)}\n`, { flag: 'wx' });
    this.pendingPorts.delete(reservation.port);
    return this.readSite(reservation.folderPath);
  }

  async create({ workspacePath, name, wordpressVersion = 'latest' }) {
    const reservation = await this.reserve({ workspacePath, name });
    try {
      const wordpress = await this.runtime.wordpress.createSiteFiles(reservation.folderPath, wordpressVersion);
      const wpConfig = createWpConfig({
        database: reservation.credentials,
        domain: reservation.url,
        tablePrefix: 'wp_',
        salts: Array.from({ length: 8 }, () => crypto.randomBytes(48).toString('base64'))
      });
      fs.writeFileSync(path.join(reservation.folderPath, 'wp-config.php'), wpConfig, { flag: 'wx' });
      fs.mkdirSync(path.join(reservation.folderPath, 'wp-content', 'uploads'), { recursive: true });
      return this.finalize(reservation, { wordpressVersion: wordpress.version });
    } catch (error) {
      await this.discard(reservation);
      throw error;
    }
  }

  // Applies a change to a site's brainpress.json and returns the updated site.
  updateConfig(site, mutate) {
    const configPath = path.join(site.folderPath, SITE_CONFIG_FILE);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (config.id !== site.id) throw new Error('The selected site configuration is missing or invalid.');
    mutate(config);
    writeJsonAtomic(configPath, config);
    return this.readSite(site.folderPath);
  }

  // Removes the site's database, database user, and stored secrets. The folder
  // is handed to removeFolder so the app can move it to the Recycle Bin.
  delete(site, { removeFolder }) {
    return this.serialize(site.id, async () => {
      const config = this.readSite(site.folderPath);
      if (!config || config.id !== site.id) throw new Error('The selected site configuration is missing or invalid.');
      await this.runtime.php.stopSite(config.id);
      this.running.delete(config.id);
      await this.runtime.database.start();
      await this.runtime.database.dropSiteDatabase(config.database.name, config.database.user || config.database.name);
      for (const key of [`site-${config.id}`, `health-${config.id}`]) {
        try { this.runtime.credentialStore.delete(key); } catch {}
      }
      await removeFolder(config.folderPath);
      return { deleted: true, id: config.id };
    });
  }

  async enableGit(site) {
    const config = this.readSite(site.folderPath);
    if (!config || config.id !== site.id) throw new Error('The selected site configuration is missing or invalid.');
    const ignorePath = path.join(config.folderPath, '.gitignore');
    if (!fs.existsSync(ignorePath)) fs.writeFileSync(ignorePath, GIT_IGNORE);
    else updateGitIgnore(ignorePath);
    return this.runtime.git.init(config.folderPath);
  }

  readSite(folderPath) {
    const configPath = path.join(folderPath, SITE_CONFIG_FILE);
    if (!fs.existsSync(configPath)) {
      const legacyPath = path.join(folderPath, LEGACY_SITE_CONFIG_FILE);
      if (!fs.existsSync(legacyPath)) return null;
      try {
        fs.renameSync(legacyPath, configPath);
      } catch {
        return null;
      }
    }
    try {
      const site = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (site.schemaVersion !== 1 || !site.id || !site.slug || !Number.isInteger(site.port)) return null;
      return {
        ...site,
        folderPath,
        gitRepository: fs.existsSync(path.join(folderPath, '.git')),
        gitConnected: hasGitRemote(folderPath)
      };
    } catch {
      return null;
    }
  }

  list(workspacePath) {
    const workspace = this.assertWorkspace(workspacePath);
    return fs.readdirSync(workspace, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => this.readSite(path.join(workspace, entry.name)))
      .filter(Boolean)
      .map((site) => ({ ...site, running: this.runtime.php?.getSiteStatus(site.id).running ?? false }));
  }

  start(site) {
    return this.serialize(site.id, () => this.startNow(site));
  }

  stop(site) {
    return this.serialize(site.id, () => this.stopNow(site));
  }

  restart(site) {
    return this.serialize(site.id, async () => {
      await this.stopNow(site);
      return this.startNow(site);
    });
  }

  async startNow(site) {
    await this.runtime.initialize();
    const config = this.readSite(site.folderPath);
    if (!config || config.id !== site.id) throw new Error('The selected site configuration is missing or invalid.');
    if (!fs.existsSync(path.join(config.folderPath, 'wp-admin', 'index.php'))) throw new Error('WordPress core files are missing from this site.');
    await this.runtime.database.start();
    const token = this.runtime.credentialStore.get(`health-${config.id}`) || crypto.randomBytes(32).toString('hex');
    this.runtime.credentialStore.set(`health-${config.id}`, token);
    await this.reclaimOrphanedServer(config, token);
    const routerPath = path.join(config.folderPath, ROUTER_FILE);
    fs.writeFileSync(routerPath, this.createRouter(token), { flag: 'w' });
    fs.rmSync(path.join(config.folderPath, LEGACY_ROUTER_FILE), { force: true });
    if (config.gitRepository) updateGitIgnore(path.join(config.folderPath, '.gitignore'));
    const phpRuntime = this.phpRuntimeFor(config);
    const phpIniPath = this.runtime.writeSitePhpIni(config.id, phpRuntime);
    try {
      const result = await this.runtime.php.startSite({
        siteId: config.id,
        documentRoot: config.folderPath,
        port: config.port,
        routerPath,
        phpRoot: phpRuntime.root,
        phpIniPath
      });
      this.running.set(config.id, { port: config.port, token, pid: result.pid });
      await this.waitForSite(config.port, token);
      this.updateConfig(config, (stored) => {
        stored.runtime = { status: 'running', pid: result.pid };
      });
      return this.toPublicSite(this.readSite(config.folderPath));
    } catch (error) {
      await this.runtime.php.stopSite(config.id).catch(() => {});
      this.updateConfig(config, (stored) => {
        stored.runtime = { status: 'stopped' };
      });
      throw error;
    }
  }

  // The bundled PHP build for a site's chosen version. A version this build
  // does not include (for example after copying a workspace from a newer
  // Brain Press) falls back to the default instead of refusing to start.
  phpRuntimeFor(config) {
    const runtime = this.runtime.resolvePhpRuntime(config.phpVersion) || this.runtime.defaultPhpRuntime();
    if (!runtime) throw new Error('No bundled PHP runtime was found. Reinstall or repair Brain Press.');
    if (runtime.minor !== config.phpVersion) {
      this.runtime.logger?.warn('site-php-version-unavailable', { siteId: config.id, requested: config.phpVersion, using: runtime.minor });
    }
    return runtime;
  }

  // Switches a site to another bundled PHP version, restarting it if it runs.
  setPhpVersion(site, minor) {
    return this.serialize(site.id, async () => {
      await this.runtime.initialize();
      const runtime = this.runtime.resolvePhpRuntime(minor);
      if (!runtime) throw new Error(`PHP ${minor} is not bundled with this version of Brain Press.`);
      const validation = await this.runtime.php.validatePhpRuntime({ phpRoot: runtime.root, phpIniPath: this.runtime.writeSitePhpIni(site.id, runtime) });
      if (!validation.valid) throw new Error(validation.error);
      const wasRunning = this.runtime.php.getSiteStatus(site.id).running;
      if (wasRunning) await this.stopNow(site);
      const updated = this.updateConfig(site, (stored) => { stored.phpVersion = runtime.minor; });
      if (wasRunning) await this.startNow(updated);
      return this.toPublicSite(this.readSite(site.folderPath));
    });
  }

  createRouter(token) {
    return `<?php
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if (preg_match('~(^|/)(?:\\.|wp-config\\.php|(?:brainpress|pressdock)\\.json)~i', $path)) {
  http_response_code(404);
  exit;
}
if ($path === '/__brainpress_health') {
    $provided = $_GET['token'] ?? '';
    if (!hash_equals(${phpString(token)}, $provided)) {
        http_response_code(404);
        exit;
    }
    header('Content-Type: text/plain');
    echo 'Brain Press local runtime';
    exit;
}
$documentRoot = realpath(__DIR__);
$requested = realpath($documentRoot . DIRECTORY_SEPARATOR . ltrim(str_replace('/', DIRECTORY_SEPARATOR, $path), DIRECTORY_SEPARATOR));
if ($requested && str_starts_with($requested, $documentRoot . DIRECTORY_SEPARATOR)) {
    if (is_file($requested)) {
        return false;
    }
    // Directory URLs such as /wp-admin/ must reach that directory's own index.php.
    if (str_ends_with($path, '/') && is_dir($requested) && is_file($requested . DIRECTORY_SEPARATOR . 'index.php')) {
        return false;
    }
}
require $documentRoot . DIRECTORY_SEPARATOR . 'index.php';
`;
  }

  probeHealth(port, token) {
    return new Promise((resolve) => {
      const request = require('node:http').get(`http://127.0.0.1:${port}/__brainpress_health?token=${encodeURIComponent(token)}`, { timeout: 1000 }, (response) => {
        let body = '';
        response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
        response.once('end', () => resolve(response.statusCode === 200 && body === 'Brain Press local runtime'));
      });
      request.once('error', () => resolve(false));
      request.once('timeout', () => { request.destroy(); resolve(false); });
    });
  }

  async waitForSite(port, token, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.probeHealth(port, token)) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`The WordPress server did not become ready on port ${port}. Review its site log.`);
  }

  // After a crash, the site's PHP server can outlive Brain Press and keep its port.
  // It is only stopped when it answers this site's secret health token and its
  // recorded PID is still a php.exe process.
  async reclaimOrphanedServer(config, token) {
    if (this.runtime.php.getSiteStatus(config.id).running) return false;
    if (await isPortAvailable(config.port)) return false;
    const pid = config.runtime?.pid;
    if (!Number.isInteger(pid) || process.platform !== 'win32') return false;
    if (!await this.probeHealth(config.port, token)) return false;
    try {
      const { stdout } = await execFileAsync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10000 });
      if (!/^"php\.exe"/im.test(stdout)) return false;
      await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
    } catch (error) {
      this.runtime.logger?.warn('site-orphan-reclaim-failed', { siteId: config.id, pid, message: error.message });
      return false;
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !await isPortAvailable(config.port)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    this.runtime.logger?.info('site-orphan-reclaimed', { siteId: config.id, pid, port: config.port });
    return true;
  }

  async stopNow(site) {
    await this.runtime.initialize();
    const config = this.readSite(site.folderPath);
    if (!config || config.id !== site.id) throw new Error('The selected site configuration is missing or invalid.');
    await this.runtime.php.stopSite(config.id);
    this.running.delete(config.id);
    return this.toPublicSite(this.updateConfig(config, (stored) => {
      stored.runtime = { status: 'stopped' };
    }));
  }

  toPublicSite(site) {
    return {
      ...site,
      running: this.runtime.php.getSiteStatus(site.id).running,
      database: { name: site.database.name, host: site.database.host, port: site.database.port }
    };
  }
}

module.exports = { LEGACY_SITE_CONFIG_FILE, SITE_CONFIG_FILE, updateGitIgnore, SiteManager, createWpConfig, hasGitRemote, localSiteUrl, makeSiteConfig, siteSlug, writeJsonAtomic };