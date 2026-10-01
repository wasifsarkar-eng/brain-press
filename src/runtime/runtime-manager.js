const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CredentialStore } = require('./credential-store');
const { DatabaseManager } = require('./database-manager');
const { createLogger } = require('./logger');
const { GitManager } = require('./git-manager');
const { PhpManager } = require('./php-manager');
const { resolveRuntimePaths } = require('./paths');
const { WPCLIManager } = require('./wpcli-manager');
const { WordPressManager } = require('./wordpress-manager');

// XML support is compiled into the Windows PHP build, so it has no DLL here.
const PHP_EXTENSIONS = [
  'php_curl.dll', 'php_exif.dll', 'php_fileinfo.dll', 'php_gd.dll', 'php_intl.dll',
  'php_mbstring.dll', 'php_mysqli.dll', 'php_openssl.dll', 'php_pdo_mysql.dll',
  'php_zip.dll'
];

function createPhpIni({ extensionPath, logPath, tempPath }) {
  const escaped = (value) => value.replace(/\\/g, '/').replace(/"/g, '\\"');
  return [
    `extension_dir="${escaped(extensionPath)}"`,
    ...PHP_EXTENSIONS.map((extension) => `extension=${extension}`),
    `error_log="${escaped(logPath)}"`,
    `upload_tmp_dir="${escaped(tempPath)}"`,
    `session.save_path="${escaped(tempPath)}"`,
    'date.timezone=UTC',
    'cgi.fix_pathinfo=1',
    'file_uploads=On',
    'upload_max_filesize=64M',
    'post_max_size=64M',
    'memory_limit=256M',
    'display_errors=Off',
    'log_errors=On',
    'max_execution_time=120',
    'max_input_time=120',
    ''
  ].join('\r\n');
}

// Each site has its own php.ini. Brain Press rewrites everything above this
// line (paths, extensions, defaults); what the user adds below it is kept.
const USER_SETTINGS_MARKER = '; ---- Your settings for this site. Lines below are kept when Brain Press updates this file. ----';

function createSitePhpIni({ extensionPath, logPath, tempPath, userSettings = '' }) {
  return [
    '; php.ini for one Brain Press site.',
    createPhpIni({ extensionPath, logPath, tempPath }).trimEnd(),
    USER_SETTINGS_MARKER,
    userSettings.replace(/^\r?\n/, '')
  ].join('\r\n');
}

function userSettingsFrom(existing) {
  const index = existing.indexOf(USER_SETTINGS_MARKER);
  return index < 0 ? '' : existing.slice(index + USER_SETTINGS_MARKER.length).replace(/^\r?\n/, '');
}

const DEFAULT_PHP_MINOR = '8.4';

class RuntimeManager {
  constructor({ userDataPath, resourcesPath, isPackaged, safeStorage, processFactory }) {
    this.paths = resolveRuntimePaths(userDataPath);
    this.runtimeRoot = path.resolve(isPackaged ? path.join(resourcesPath, 'runtime') : path.join(resourcesPath, 'build', 'runtime'));
    this.safeStorage = safeStorage;
    this.processFactory = processFactory;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return this;
    for (const directory of Object.values(this.paths)) fs.mkdirSync(directory, { recursive: true });
    const logger = createLogger(path.join(this.paths.logs, 'brainpress.log'), 'runtime');
    const credentialStore = new CredentialStore({
      safeStorage: this.safeStorage,
      filePath: path.join(this.paths.config, 'credentials.json')
    });
    const settingsPath = path.join(this.paths.config, 'runtime.json');
    let settings = { version: 1, databasePort: null };
    try {
      const stored = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (stored.version === 1 && Number.isInteger(stored.databasePort)) settings = stored;
    } catch (error) {
      if (error.code !== 'ENOENT') logger?.warn('runtime-settings-read-failed', { message: error.message });
    }
    const saveSettings = () => {
      const tempPath = `${settingsPath}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(settings, null, 2));
      fs.renameSync(tempPath, settingsPath);
    };
    const rootPassword = credentialStore.getOrCreate('mariadb-root', () => crypto.randomBytes(32).toString('hex'));
    const phpRoot = path.join(this.runtimeRoot, 'php');
    const phpIniPath = path.join(this.paths.config, 'php.ini');
    fs.mkdirSync(path.dirname(phpIniPath), { recursive: true });
    // php.ini is managed by Brain Press, so it is refreshed whenever the bundled
    // runtime location or the managed settings change.
    const phpIni = createPhpIni({
      extensionPath: path.join(phpRoot, 'ext'),
      logPath: path.join(this.paths.logs, 'php-error.log'),
      tempPath: this.paths.cache
    });
    if (!fs.existsSync(phpIniPath) || fs.readFileSync(phpIniPath, 'utf8') !== phpIni) {
      fs.writeFileSync(phpIniPath, phpIni);
    }

    this.credentialStore = credentialStore;
    this.logger = logger;
    this.php = new PhpManager({
      phpRoot,
      phpIniPath,
      logsPath: this.paths.logs,
      logger,
      processFactory: this.processFactory
    });
    this.database = new DatabaseManager({
      mariadbRoot: path.join(this.runtimeRoot, 'mariadb'),
      dataPath: this.paths.database,
      logsPath: this.paths.logs,
      rootPassword,
      port: settings.databasePort,
      onPortAllocated: (port) => {
        settings.databasePort = port;
        saveSettings();
      },
      logger,
      processFactory: this.processFactory
    });
    this.wpcli = new WPCLIManager({
      phpExecutable: path.join(phpRoot, 'php.exe'),
      phpIniPath,
      pharPath: path.join(this.runtimeRoot, 'wp-cli', 'wp-cli.phar'),
      cachePath: path.join(this.paths.cache, 'wp-cli'),
      logger
    });
    this.git = new GitManager({ gitRoot: path.join(this.runtimeRoot, 'git'), logger });
    let runtimeManifest = {};
    try {
      runtimeManifest = JSON.parse(fs.readFileSync(path.join(this.runtimeRoot, 'runtime-manifest.json'), 'utf8'));
    } catch {
      // Development may stage runtimes before the manifest is generated.
    }
    this.wordpress = new WordPressManager({
      cachePath: this.paths.wordpressCache,
      bundledCachePath: path.join(this.runtimeRoot, 'wordpress'),
      defaultVersion: runtimeManifest.wordpressVersion,
      tempPath: this.paths.cache,
      logger
    });
    this.runtimeManifest = runtimeManifest;
    this.initialized = true;
    return this;
  }

  // The PHP versions bundled with this build, newest first. The default
  // (runtime/php) is 8.4; older ones live in runtime/php-8.x.
  listPhpRuntimes() {
    const listed = Array.isArray(this.runtimeManifest?.phpVersions) && this.runtimeManifest.phpVersions.length
      ? this.runtimeManifest.phpVersions
      : (() => {
          try {
            return fs.readdirSync(this.runtimeRoot)
              .map((name) => (name === 'php' ? { minor: DEFAULT_PHP_MINOR, folder: name } : /^php-(\d+\.\d+)$/.test(name) ? { minor: name.slice(4), folder: name } : null))
              .filter(Boolean);
          } catch {
            return [];
          }
        })();
    return listed
      .map((entry) => ({ minor: entry.minor, version: entry.version || entry.minor, root: path.join(this.runtimeRoot, entry.folder), isDefault: entry.folder === 'php' }))
      .filter((entry) => fs.existsSync(path.join(entry.root, 'php.exe')))
      .sort((a, b) => b.minor.localeCompare(a.minor, undefined, { numeric: true }));
  }

  resolvePhpRuntime(minor) {
    const runtimes = this.listPhpRuntimes();
    return runtimes.find((entry) => entry.minor === String(minor)) || null;
  }

  defaultPhpRuntime() {
    const runtimes = this.listPhpRuntimes();
    return runtimes.find((entry) => entry.isDefault) || runtimes[0] || null;
  }

  sitePhpIniPath(siteId) {
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(String(siteId))) throw new Error('Invalid site id.');
    return path.join(this.paths.config, 'sites', String(siteId), 'php.ini');
  }

  // Writes the site's php.ini for one PHP version, keeping the user's own lines.
  writeSitePhpIni(siteId, phpRuntime) {
    const iniPath = this.sitePhpIniPath(siteId);
    fs.mkdirSync(path.dirname(iniPath), { recursive: true });
    const existing = fs.existsSync(iniPath) ? fs.readFileSync(iniPath, 'utf8') : '';
    const next = createSitePhpIni({
      extensionPath: path.join(phpRuntime.root, 'ext'),
      logPath: path.join(this.paths.logs, `php-${siteId}.log`),
      tempPath: this.paths.cache,
      userSettings: userSettingsFrom(existing) || '; For example: memory_limit=512M\r\n'
    });
    if (next !== existing) fs.writeFileSync(iniPath, next);
    return iniPath;
  }

  async getStatus() {
    await this.initialize();
    const [php, database] = await Promise.all([
      this.php.validatePhpRuntime(),
      this.database.getStatus()
    ]);
    return {
      ready: php.valid && database.running,
      php,
      database,
      wpcli: this.wpcli.available,
      runtimeRoot: this.runtimeRoot,
      dataRoot: this.paths.root
    };
  }

  async stopAll() {
    if (!this.initialized) return;
    await this.php.stopAll();
    await this.database.stop();
  }
}

module.exports = { DEFAULT_PHP_MINOR, RuntimeManager, USER_SETTINGS_MARKER, createPhpIni, createSitePhpIni, userSettingsFrom, PHP_EXTENSIONS };