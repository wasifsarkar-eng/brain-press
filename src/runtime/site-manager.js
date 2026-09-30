const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { allocatePort, isPortAvailable } = require('./ports');

const execFileAsync = promisify(execFile);
const SITE_CONFIG_FILE = 'pressdock.json';
const SITE_PORT_RANGE = { start: 8010, end: 8999 };

// pressdock.json lives in a user workspace that may be synced or shared, so the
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

class SiteManager {
  constructor({ runtime, gitInit }) {
    this.runtime = runtime;
    this.gitInit = gitInit;
    this.running = new Map();
    this.queues = new Map();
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

  async create({ workspacePath, name, wordpressVersion = 'latest', initializeGit = true }) {
    await this.runtime.initialize();
    const workspace = this.assertWorkspace(workspacePath);
    const slug = siteSlug(name);
    const folderPath = path.resolve(workspace, slug);
    const relative = path.relative(workspace, folderPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('The site path is outside the selected workspace.');
    if (fs.existsSync(folderPath)) throw new Error('A folder with that name already exists in this workspace.');

    fs.mkdirSync(folderPath, { recursive: false });
    let credentials;
    try {
      await this.runtime.database.start();
      // Stopped sites keep their saved port, so it must not be handed out again.
      const reserved = this.list(workspace).map((site) => site.port);
      const port = await allocatePort({ ...SITE_PORT_RANGE, excluded: reserved });
      const wordpress = await this.runtime.wordpress.createSiteFiles(folderPath, wordpressVersion);
      const id = crypto.randomUUID();
      credentials = await this.runtime.database.createSiteDatabase(id, name);
      const credentialId = `site-${id}`;
      this.runtime.credentialStore.set(credentialId, credentials.password);
      const site = makeSiteConfig({
        id,
        name: String(name).trim(),
        slug,
        wordpressVersion: wordpress.version,
        database: credentials,
        port,
        createdAt: new Date().toISOString()
      });
      site.database.credentialId = credentialId;
      const wpConfig = createWpConfig({
        database: credentials,
        domain: site.domain,
        tablePrefix: site.database.tablePrefix,
        salts: Array.from({ length: 8 }, () => crypto.randomBytes(48).toString('base64'))
      });
      fs.writeFileSync(path.join(folderPath, 'wp-config.php'), wpConfig, { flag: 'wx' });
      fs.writeFileSync(path.join(folderPath, SITE_CONFIG_FILE), `${JSON.stringify(site, null, 2)}\n`, { flag: 'wx' });
      fs.writeFileSync(path.join(folderPath, 'README.md'), `# ${site.name}\n\nLocal WordPress site managed by PressDock.\n\n- URL: ${site.domain}\n- WordPress: ${site.wordpressVersion}\n- PHP: ${site.phpVersion}\n- Git: local repository\n`);
      fs.writeFileSync(path.join(folderPath, '.gitignore'), 'wp-config.php\n.pressdock-router.php\n*.log\nwp-content/uploads/*\n!wp-content/uploads/.gitkeep\n');
      fs.mkdirSync(path.join(folderPath, 'wp-content', 'uploads'), { recursive: true });
      fs.writeFileSync(path.join(folderPath, 'wp-content', 'uploads', '.gitkeep'), '');

      let gitConnected = false;
      if (initializeGit && this.gitInit) {
        try {
          await this.gitInit(folderPath);
          gitConnected = true;
        } catch (error) {
          this.runtime.logger?.warn('site-git-init-failed', { siteId: id, message: error.message });
        }
      }
      return { ...site, folderPath, gitConnected };
    } catch (error) {
      if (credentials?.database) {
        try { await this.runtime.database.dropSiteDatabase(credentials.database, credentials.user); } catch {}
      }
      fs.rmSync(folderPath, { recursive: true, force: true });
      throw error;
    }
  }

  readSite(folderPath) {
    const configPath = path.join(folderPath, SITE_CONFIG_FILE);
    if (!fs.existsSync(configPath)) return null;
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
    const routerPath = path.join(config.folderPath, '.pressdock-router.php');
    fs.writeFileSync(routerPath, this.createRouter(token), { flag: 'w' });
    try {
      const result = await this.runtime.php.startSite({
        siteId: config.id,
        documentRoot: config.folderPath,
        port: config.port,
        routerPath
      });
      this.running.set(config.id, { port: config.port, token, pid: result.pid });
      await this.waitForSite(config.port, token);
      config.runtime.status = 'running';
      config.runtime.pid = result.pid;
      fs.writeFileSync(path.join(config.folderPath, SITE_CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
      return this.toPublicSite(config);
    } catch (error) {
      await this.runtime.php.stopSite(config.id).catch(() => {});
      config.runtime.status = 'stopped';
      delete config.runtime.pid;
      fs.writeFileSync(path.join(config.folderPath, SITE_CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
      throw error;
    }
  }

  createRouter(token) {
    return `<?php
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if (preg_match('~(^|/)(?:\\.|wp-config\\.php|pressdock\\.json)~i', $path)) {
  http_response_code(404);
  exit;
}
if ($path === '/__pressdock_health') {
    $provided = $_GET['token'] ?? '';
    if (!hash_equals(${phpString(token)}, $provided)) {
        http_response_code(404);
        exit;
    }
    header('Content-Type: text/plain');
    echo 'PressDock local runtime';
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
      const request = require('node:http').get(`http://127.0.0.1:${port}/__pressdock_health?token=${encodeURIComponent(token)}`, { timeout: 1000 }, (response) => {
        let body = '';
        response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
        response.once('end', () => resolve(response.statusCode === 200 && body === 'PressDock local runtime'));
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

  // After a crash, the site's PHP server can outlive PressDock and keep its port.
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
    config.runtime.status = 'stopped';
    delete config.runtime.pid;
    fs.writeFileSync(path.join(config.folderPath, SITE_CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
    return this.toPublicSite(config);
  }

  toPublicSite(site) {
    return {
      ...site,
      running: this.runtime.php.getSiteStatus(site.id).running,
      database: { name: site.database.name, host: site.database.host, port: site.database.port }
    };
  }
}

module.exports = { SITE_CONFIG_FILE, SiteManager, createWpConfig, hasGitRemote, localSiteUrl, makeSiteConfig, siteSlug };