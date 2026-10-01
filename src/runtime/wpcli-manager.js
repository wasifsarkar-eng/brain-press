const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

// Runs the bundled, checksum-verified WP-CLI with Brain Press's bundled PHP.
// It is used locally only: rewriting URLs in a pulled database and preparing
// the database that is pushed back to cPanel. The server never needs WP-CLI.
class WPCLIManager {
  constructor({ phpExecutable, phpIniPath, pharPath, cachePath, logger }) {
    this.phpExecutable = phpExecutable;
    this.phpIniPath = phpIniPath;
    this.pharPath = pharPath;
    this.cachePath = cachePath;
    this.logger = logger;
  }

  get available() {
    return fs.existsSync(this.pharPath) && fs.existsSync(this.phpExecutable);
  }

  async run(sitePath, args, { env = {}, timeout = 30 * 60 * 1000 } = {}) {
    if (!this.available) throw new Error('The bundled WP-CLI runtime is missing. Reinstall or repair Brain Press.');
    fs.mkdirSync(this.cachePath, { recursive: true });
    try {
      const result = await execFileAsync(this.phpExecutable, [
        '-c', this.phpIniPath,
        '-d', 'memory_limit=1024M',
        '-d', 'max_execution_time=0',
        '-d', 'display_errors=stderr',
        this.pharPath,
        `--path=${sitePath}`,
        '--skip-plugins',
        '--skip-themes',
        '--no-color',
        ...args
      ], {
        cwd: sitePath,
        windowsHide: true,
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          ...env,
          HOME: this.cachePath,
          WP_CLI_CACHE_DIR: path.join(this.cachePath, 'cache'),
          WP_CLI_PACKAGES_DIR: path.join(this.cachePath, 'packages'),
          WP_CLI_CONFIG_PATH: path.join(this.cachePath, 'config.yml'),
          WP_CLI_DISABLE_AUTO_CHECK_UPDATE: '1'
        }
      });
      return result.stdout.trim();
    } catch (error) {
      const detail = String(error.stderr || error.stdout || error.message).trim();
      this.logger?.warn('wpcli-command-failed', { command: args[0], detail: detail.slice(0, 2000) });
      throw new Error(`WP-CLI ${args[0]} failed: ${detail.split(/\r?\n/).filter(Boolean).slice(-3).join(' ') || error.message}`);
    }
  }

  // `rewrite` comes from buildUrlRewrite(). With exportPath the database is not
  // changed; WP-CLI writes a transformed SQL copy instead.
  async rewriteUrls(sitePath, rewrite, { tablePrefixOnly = true, exportPath } = {}) {
    const args = [
      'search-replace',
      rewrite.pattern,
      rewrite.replacement,
      '--regex',
      `--regex-delimiter=${rewrite.delimiter}`,
      tablePrefixOnly ? '--all-tables-with-prefix' : '--all-tables',
      '--skip-columns=guid',
      '--report-changed-only'
    ];
    if (exportPath) args.push(`--export=${exportPath}`);
    return this.run(sitePath, args);
  }
}

module.exports = { WPCLIManager };
