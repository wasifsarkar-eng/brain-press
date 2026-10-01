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
    this.initialized = true;
    return this;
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

module.exports = { RuntimeManager, createPhpIni, PHP_EXTENSIONS };