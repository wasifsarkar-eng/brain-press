const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

// Files Brain Press adds to a local site for one-click admin login. They are
// never pushed to cPanel or committed to Git.
const LOGIN_PLUGIN = 'brainpress-login.php';
const LOGIN_TOKEN = '.brainpress-login.json';
const LOGIN_TOKEN_TTL_MS = 60 * 1000;
const LOCAL_ONLY_FILES = new Set([LOGIN_PLUGIN, LOGIN_TOKEN]);

// A must-use plugin that exchanges a single-use, short-lived token for a login
// cookie. Only Brain Press can write the token file, the file is deleted on the
// first request that names a token, and only requests from this computer count.
const LOGIN_PLUGIN_SOURCE = `<?php
/**
 * Plugin Name: Brain Press one-time login
 * Description: Lets Brain Press open this local copy already logged in. It does nothing without a one-time token from Brain Press, and Brain Press never pushes it to a server.
 */
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}
add_action( 'init', function () {
	if ( ! isset( $_GET['brainpress_login'] ) || ! is_string( $_GET['brainpress_login'] ) ) {
		return;
	}
	$remote = isset( $_SERVER['REMOTE_ADDR'] ) ? $_SERVER['REMOTE_ADDR'] : '';
	if ( ! in_array( $remote, array( '127.0.0.1', '::1' ), true ) ) {
		return;
	}
	$file = __DIR__ . '/${LOGIN_TOKEN}';
	$data = is_readable( $file ) ? json_decode( (string) file_get_contents( $file ), true ) : null;
	if ( file_exists( $file ) ) {
		unlink( $file );
	}
	$token = wp_unslash( $_GET['brainpress_login'] );
	$valid = is_array( $data ) && ! empty( $data['hash'] ) && ! empty( $data['user'] ) && ! empty( $data['expires'] )
		&& time() <= (int) $data['expires'] && hash_equals( (string) $data['hash'], hash( 'sha256', $token ) );
	$user = $valid ? get_user_by( 'id', (int) $data['user'] ) : false;
	if ( ! $user || ! user_can( $user, 'manage_options' ) ) {
		wp_die( 'This Brain Press login link has already been used or has expired. Choose Login as admin in Brain Press again.', 'Login link expired', array( 'response' => 403 ) );
	}
	wp_set_current_user( $user->ID );
	wp_set_auth_cookie( $user->ID, false, is_ssl() );
	wp_safe_redirect( admin_url() );
	exit;
}, 1 );
`;

function muPluginsDir(sitePath) {
  return path.join(sitePath, 'wp-content', 'mu-plugins');
}

// Writes the login plugin (if missing or outdated) and a fresh token for one
// user. Returns the token; only its SHA-256 is stored on disk.
function createLoginToken(sitePath, userId, { now = Date.now(), ttlMs = LOGIN_TOKEN_TTL_MS } = {}) {
  if (!Number.isInteger(userId) || userId < 1) throw new Error('Choose an administrator to log in as.');
  const directory = muPluginsDir(sitePath);
  fs.mkdirSync(directory, { recursive: true });
  const pluginPath = path.join(directory, LOGIN_PLUGIN);
  if (!fs.existsSync(pluginPath) || fs.readFileSync(pluginPath, 'utf8') !== LOGIN_PLUGIN_SOURCE) {
    fs.writeFileSync(pluginPath, LOGIN_PLUGIN_SOURCE);
  }
  const token = crypto.randomBytes(32).toString('hex');
  const record = {
    hash: crypto.createHash('sha256').update(token).digest('hex'),
    user: userId,
    expires: Math.floor((now + ttlMs) / 1000)
  };
  const tokenPath = path.join(directory, LOGIN_TOKEN);
  const temp = `${tokenPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record));
  fs.renameSync(temp, tokenPath);
  return token;
}

function isLocalOnlyFile(relativePath) {
  const segments = relativePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').split('/');
  return segments.length === 3 && segments[0] === 'wp-content' && segments[1] === 'mu-plugins' && LOCAL_ONLY_FILES.has(segments[2]);
}

// ---------- WordPress releases

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'BrainPress' }, timeout: 15000 }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`WordPress.org answered HTTP ${response.statusCode}.`));
        return;
      }
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.once('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('WordPress.org sent an unreadable version list.'));
        }
      });
    });
    request.once('timeout', () => request.destroy(new Error('WordPress.org did not answer in time.')));
    request.once('error', (error) => reject(new Error(`Could not reach WordPress.org to list versions: ${error.message}`)));
  });
}

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

// From WordPress.org's { "6.4.3": "outdated", ... } map: the newest release of
// each major branch (6.4, 6.5, ...), newest branches first.
function latestPerBranch(stableCheck, branches = 12) {
  const byBranch = new Map();
  for (const [version, status] of Object.entries(stableCheck || {})) {
    if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) continue;
    const branch = version.split('.').slice(0, 2).join('.');
    const current = byBranch.get(branch);
    if (!current || compareVersions(version, current.version) > 0) byBranch.set(branch, { version, status });
  }
  return [...byBranch.values()]
    .sort((a, b) => compareVersions(b.version, a.version))
    .slice(0, branches)
    .map((entry) => ({ ...entry, insecure: entry.status === 'insecure' }));
}

function assertWordPressVersion(version) {
  const value = String(version || '').trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(value)) throw new Error('Enter a WordPress version such as 6.8.3.');
  return value;
}

function readWordPressVersion(sitePath) {
  try {
    return fs.readFileSync(path.join(sitePath, 'wp-includes', 'version.php'), 'utf8').match(/\$wp_version\s*=\s*'([^']+)'/)?.[1] || null;
  } catch {
    return null;
  }
}

const PLUGIN_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

class SiteTools {
  constructor({ runtime, siteManager, getJsonImpl = getJson }) {
    this.runtime = runtime;
    this.siteManager = siteManager;
    this.getJson = getJsonImpl;
    this.versionsCache = null;
  }

  async wp(site, args, options) {
    await this.runtime.initialize();
    await this.runtime.database.start();
    return this.runtime.wpcli.run(site.folderPath, args, options);
  }

  async wpJson(site, args) {
    const output = await this.wp(site, args);
    try {
      return JSON.parse(output || '[]');
    } catch {
      throw new Error(`WP-CLI returned something unexpected: ${output.slice(0, 200)}`);
    }
  }

  // ---------- Login as admin
  async listAdmins(site) {
    let users;
    try {
      users = await this.wpJson(site, ['user', 'list', '--role=administrator', '--fields=ID,user_login,display_name,user_email', '--format=json']);
    } catch (error) {
      if (/is not installed|wp_users|doesn't exist/i.test(error.message)) {
        throw new Error('WordPress is not set up on this site yet. Open the site and finish the installation first.');
      }
      throw error;
    }
    return users.map((user) => ({ id: Number(user.ID), login: user.user_login, name: user.display_name || user.user_login, email: user.user_email }));
  }

  async adminLoginUrl(site, userId) {
    const admins = await this.listAdmins(site);
    const user = admins.find((entry) => entry.id === Number(userId));
    if (!user) throw new Error('That user is not an administrator of this site.');
    const token = createLoginToken(site.folderPath, user.id);
    return { url: `http://localhost:${site.port}/?brainpress_login=${token}`, user };
  }

  // ---------- Plugins
  async listPlugins(site) {
    const plugins = await this.wpJson(site, ['plugin', 'list', '--fields=name,title,status,version,update', '--format=json']);
    return plugins
      .filter((plugin) => plugin.name !== LOGIN_PLUGIN.replace(/\.php$/, ''))
      .map((plugin) => ({
        name: plugin.name,
        title: plugin.title || plugin.name,
        status: plugin.status,
        version: plugin.version || '',
        update: plugin.update === 'available',
        canToggle: ['active', 'inactive', 'active-network'].includes(plugin.status)
      }));
  }

  // Runs with other plugins skipped (as every Brain Press WP-CLI call does), so
  // a plugin that crashes the site can still be switched off.
  async setPluginActive(site, name, active) {
    if (!PLUGIN_NAME.test(String(name))) throw new Error('That plugin name is not valid.');
    await this.wp(site, ['plugin', active ? 'activate' : 'deactivate', String(name)]);
    return this.listPlugins(site);
  }

  async deactivateAllPlugins(site) {
    await this.wp(site, ['plugin', 'deactivate', '--all']);
    return this.listPlugins(site);
  }

  // ---------- WordPress version
  async listWordPressVersions() {
    if (!this.versionsCache || Date.now() - this.versionsCache.at > 30 * 60 * 1000) {
      const releases = latestPerBranch(await this.getJson('https://api.wordpress.org/core/stable-check/1.0/'));
      this.versionsCache = { at: Date.now(), releases };
    }
    return this.versionsCache.releases;
  }

  // Backs up the database, installs the requested core release over the
  // current one, verifies it against WordPress.org checksums, and upgrades the
  // database if needed. The site is stopped meanwhile and restarted after.
  async setWordPressVersion(site, rawVersion, { backupPath, onProgress = () => {} } = {}) {
    const version = assertWordPressVersion(rawVersion);
    const current = readWordPressVersion(site.folderPath);
    if (current === version) throw new Error(`This site already runs WordPress ${version}.`);
    const wasRunning = this.runtime.php.getSiteStatus(site.id).running;
    onProgress({ message: 'Backing up the local database' });
    await this.runtime.database.start();
    await this.runtime.database.exportDatabase(site.database.name, backupPath);
    if (wasRunning) await this.siteManager.stop(site);
    try {
      onProgress({ message: `Downloading and installing WordPress ${version}` });
      await this.wp(site, ['core', 'update', `--version=${version}`, '--force'], { timeout: 15 * 60 * 1000 });
      onProgress({ message: 'Checking core files against WordPress.org checksums' });
      await this.wp(site, ['core', 'verify-checksums', `--version=${version}`]);
      onProgress({ message: 'Updating the database for this version' });
      await this.wp(site, ['core', 'update-db']);
    } finally {
      if (wasRunning) await this.siteManager.start(site).catch(() => {});
    }
    const installed = readWordPressVersion(site.folderPath);
    if (installed !== version) throw new Error(`WordPress reports version ${installed || 'unknown'} after the change, not ${version}.`);
    return this.siteManager.updateConfig(site, (config) => { config.wordpressVersion = installed; });
  }
}

module.exports = {
  LOGIN_PLUGIN,
  LOGIN_PLUGIN_SOURCE,
  LOGIN_TOKEN,
  SiteTools,
  assertWordPressVersion,
  compareVersions,
  createLoginToken,
  isLocalOnlyFile,
  latestPerBranch,
  readWordPressVersion
};
