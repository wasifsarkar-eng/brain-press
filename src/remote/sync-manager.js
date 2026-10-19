const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const tar = require('tar');
const { accountType, assertPathInAccount, buildLiveTarget, findAccountForLink } = require('./accounts');
const { HostKeyError, RemoteCommandError, SshSession } = require('./ssh-session');
const { SessionPool } = require('./session-pool');
const { MysqlCompatTransform, serverTableNamer } = require('./sql-compat');
const { buildUrlRewrite, parseSiteUrl } = require('./url-rewrite');
const { adaptWpConfigForLocal, adaptWpConfigForServer, parseDbHost, parseWpConfig, wordpressHtaccess } = require('./wp-config');
const scripts = require('./remote-scripts');
const { normalizeRemotePath, remoteProjectKey } = require('./shell');
const { ConnectorClient, CONNECTOR_BASENAME } = require('./connector-client');
const { localSiteUrl } = require('../runtime/site-manager');
const { isLocalOnlyFile, readWordPressVersion } = require('../runtime/site-tools');

// Files that describe one environment and must never travel between them.
const NEVER_SYNC_ROOT = new Set([
  'wp-config.php', '.htaccess', '.user.ini', 'php.ini', '.git', '.gitignore', 'error_log',
  'brainpress.json', '.brainpress-router.php', 'pressdock.json', '.pressdock-router.php'
]);
// Brain Press keeps its server files in ~/.brainpress. Backups taken by
// PressDock, before the rename, stay in ~/.pressdock and can still be restored.
const REMOTE_ROOT = '.brainpress';
const LEGACY_REMOTE_ROOT = '.pressdock';
const NEVER_PUSH_ANYWHERE = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', 'error_log', 'debug.log']);
const PUSH_SCOPES = ['database', 'themes', 'plugins', 'uploads', 'core'];
const HISTORY_LIMIT = 20;
const LOCAL_BACKUPS_KEPT = 10;

function stamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

function tabbedRows(text) {
  return String(text).split(/\r?\n/).filter(Boolean).map((line) => line.split('\t'));
}

function parseStats(stdout) {
  const stats = { serverVersion: null, siteUrl: null, home: null, posts: null, comments: null, users: null, tables: null, tableNames: [] };
  for (const [label, ...values] of tabbedRows(stdout)) {
    if (label === 'VERSION') stats.serverVersion = values[0] || null;
    else if (label === 'SITEURL') stats.siteUrl = values[0] || null;
    else if (label === 'HOME') stats.home = values[0] || null;
    else if (label === 'POSTS') stats.posts = { count: Number(values[0]), lastModified: values[1] || '' };
    else if (label === 'COMMENTS') stats.comments = { count: Number(values[0]), lastDate: values[1] || '' };
    else if (label === 'USERS') stats.users = Number(values[0]);
    else if (label === 'TABLE_NAME') stats.tableNames.push(values[0]);
    else if (label === 'TABLES') stats.tables = { site: Number(values[0]), other: Number(values[1]), bytes: Number(values[2]) };
  }
  return stats;
}

function comparableUrl(url) {
  const parsed = parseSiteUrl(url);
  return `${parsed.host}/${parsed.segments.join('/')}`;
}

// Describes what changed on the server since Brain Press last synced, so a push
// cannot silently overwrite new orders, comments, or edits made on the live site.
function describeDrift(baseline, current) {
  if (!baseline) return ['Brain Press has no record of the server state for this site, so it cannot tell whether the live database changed.'];
  const changes = [];
  if (baseline.posts && current.posts && (baseline.posts.count !== current.posts.count || baseline.posts.lastModified !== current.posts.lastModified)) {
    changes.push(`Posts, pages, or orders changed on the server (${baseline.posts.count} → ${current.posts.count} items, last edit ${current.posts.lastModified || 'unknown'}).`);
  }
  if (baseline.comments && current.comments && (baseline.comments.count !== current.comments.count || baseline.comments.lastDate !== current.comments.lastDate)) {
    changes.push(`Comments changed on the server (${baseline.comments.count} → ${current.comments.count}).`);
  }
  if (Number.isFinite(baseline.users) && Number.isFinite(current.users) && baseline.users !== current.users) {
    changes.push(`User accounts changed on the server (${baseline.users} → ${current.users}).`);
  }
  return changes;
}

function baselineFrom(stats) {
  return { posts: stats.posts, comments: stats.comments, users: stats.users, recordedAt: new Date().toISOString() };
}

// Domains and their document roots from cPanel's DomainInfo::domains_data, as
// folders relative to the home directory.
function parseDomainRoots(data, home) {
  const roots = new Map();
  const visit = (value) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (typeof value.domain === 'string' && typeof value.documentroot === 'string' && home) {
      const root = value.documentroot.replace(/\/+$/, '');
      if (root.startsWith(`${home}/`) && !roots.has(value.domain.toLowerCase())) {
        roots.set(value.domain.toLowerCase(), { domain: value.domain.toLowerCase(), folder: root.slice(home.length + 1) });
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(data);
  return [...roots.values()];
}

// The live URL of a folder: the domain whose document root holds it most
// closely, plus the rest of the path.
function suggestLiveUrl(domains, folder) {
  let best = null;
  for (const entry of domains) {
    if ((folder === entry.folder || folder.startsWith(`${entry.folder}/`)) && (!best || entry.folder.length > best.folder.length)) best = entry;
  }
  if (!best) return null;
  const rest = folder.slice(best.folder.length).replace(/^\//, '');
  return `https://${best.domain}${rest ? `/${rest}` : ''}`;
}

function uapiData(stdout, action) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout).trim());
  } catch {
    throw new Error(`cPanel gave an unreadable answer when asked to ${action}.`);
  }
  const result = parsed?.result || parsed;
  if (Number(result?.status) !== 1) {
    const reason = [].concat(result?.errors || []).filter(Boolean).join(' ');
    throw new Error(`cPanel could not ${action}${reason ? `: ${reason}` : '.'}`);
  }
  return result.data;
}

const ALPHANUMERIC = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function randomAlphanumeric(length) {
  return Array.from(crypto.randomBytes(length), (byte) => ALPHANUMERIC[byte % ALPHANUMERIC.length]).join('');
}

// Letters and digits only, so it needs no escaping anywhere it travels, with
// every character class cPanel's password strength check looks for.
function databasePassword() {
  for (;;) {
    const password = randomAlphanumeric(28);
    if (/[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password)) return password;
  }
}

// The account's database prefix (such as "acct_"), a name from the site, and
// a random tail so a second publish never collides with the first.
function databaseNameFor(site, { prefix = '', maxDatabase = 64, maxUser = 32 } = {}) {
  const tail = randomAlphanumeric(4).toLowerCase();
  const room = Math.max(1, Math.min(maxDatabase, maxUser) - prefix.length - tail.length - 1);
  const base = String(site.slug || site.name || 'site').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, room) || 'wp';
  return `${prefix}${base}_${tail}`;
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
}

class SyncManager {
  // publishDatabaseHost is DB_HOST for sites published with Brain Press; cPanel
  // databases are always on localhost, tests point it elsewhere.
  constructor({ runtime, siteManager, getAccounts, onAccountsChanged, logger, sessionFactory, publishDatabaseHost = 'localhost' }) {
    this.publishDatabaseHost = publishDatabaseHost;
    this.runtime = runtime;
    this.siteManager = siteManager;
    this.getAccounts = getAccounts;
    this.onAccountsChanged = onAccountsChanged || (() => {});
    this.logger = logger;
    this.sessionFactory = sessionFactory || (() => new SshSession({ logger }));
    this.pool = new SessionPool({ openSession: (account) => this.openSession(account) });
    this.discoveries = new Map();
    this.siteLocks = new Set();
  }

  get paths() {
    return this.runtime.paths;
  }

  account(accountId) {
    const account = this.getAccounts().find((entry) => entry.id === accountId);
    if (!account) throw new Error('That cPanel account is no longer configured.');
    return account;
  }

  accountForSite(site) {
    if (!site.remote) throw new Error(`${site.name} was not pulled from cPanel, so it has no server to push to.`);
    const account = findAccountForLink(this.getAccounts(), site.remote);
    if (!account) throw new Error(`Add the cPanel account ${site.remote.username}@${site.remote.host} again to sync ${site.name}.`);
    return account;
  }

  // Links a site to a live target, so a push can go to the live server as well
  // as the dev server it was pulled from. The live account may be a connector
  // (no-SSH) account or a normal SSH account.
  setLiveTarget(site, { accountId, remotePath, liveUrl } = {}) {
    const account = this.account(accountId);
    const liveTarget = buildLiveTarget({ account, remotePath, liveUrl });
    this.siteManager.updateConfig(site, (stored) => { stored.liveTarget = liveTarget; });
    return liveTarget;
  }

  clearLiveTarget(site) {
    this.siteManager.updateConfig(site, (stored) => { delete stored.liveTarget; });
  }

  // The account and link for a chosen push target: 'live' (over the connector or
  // over SSH, per the live account) or the default 'dev' (the SSH server the
  // site was pulled from).
  targetForSite(site, which = 'dev') {
    if (which === 'live') {
      if (!site.liveTarget) throw new Error(`${site.name} has no live target yet. Link one first.`);
      const account = findAccountForLink(this.getAccounts(), site.liveTarget);
      if (!account) throw new Error(`Add the live account ${site.liveTarget.username}@${site.liveTarget.host} again to sync ${site.name}.`);
      const transport = accountType(account) === 'connector' ? 'connector' : 'ssh';
      return { transport, account, link: site.liveTarget };
    }
    return { transport: 'ssh', account: this.accountForSite(site), link: site.remote };
  }

  async openSession(account) {
    const secret = this.runtime.credentialStore.get(account.credentialId);
    const options = {
      host: account.host,
      port: account.port,
      username: account.username,
      expectedFingerprint: account.hostKeyFingerprint || null
    };
    if (account.authType === 'key') {
      try {
        options.privateKey = fs.readFileSync(account.privateKeyPath);
      } catch {
        throw new Error(`The SSH key file ${account.privateKeyPath} could not be read.`);
      }
      options.passphrase = secret || undefined;
    } else {
      if (!secret) throw new Error('Enter the cPanel password for this account.');
      options.password = secret;
    }
    const session = this.sessionFactory();
    await session.connect(options);
    return session;
  }

  // Connects once to check the login and SSH access. An unknown server returns
  // its fingerprint so the user can confirm it before anything else happens.
  async testAccount(accountId) {
    const account = this.account(accountId);
    try {
      const result = await this.pool.run(account, (session) => session.runScript('printf "brainpress-ok\\t%s\\n" "$HOME"'));
      const line = tabbedRows(result.stdout).find(([marker]) => marker === 'brainpress-ok');
      if (!line) throw new Error('Shell access looks disabled for this cPanel account. Ask your host to enable SSH access.');
      return { ok: true, home: line[1] || null, fingerprint: account.hostKeyFingerprint };
    } catch (error) {
      if (error instanceof HostKeyError && error.kind === 'unknown') {
        return { ok: false, needsTrust: true, fingerprint: error.fingerprint };
      }
      throw error;
    }
  }

  forgetAccount(accountId) {
    this.pool.close(accountId);
    this.discoveries.delete(accountId);
  }

  async discover(accountId) {
    const account = this.account(accountId);
    return this.pool.run(account, (session) => this.discoverWith(account, session));
  }

  async discoverWith(account, session) {
    const result = await session.runScript(scripts.discoverScript(account.webRoots));
    const projects = [];
    const missingRoots = [];
    for (const [type, remotePath, version, configLocation] of tabbedRows(result.stdout)) {
      if (type === 'MISSING') {
        missingRoots.push(remotePath);
        continue;
      }
      if (!remotePath || !['WP', 'DIR'].includes(type)) continue;
      let normalized;
      try {
        normalized = normalizeRemotePath(remotePath);
      } catch {
        continue;
      }
      projects.push({
        path: normalized,
        name: normalized.split('/').pop(),
        isRoot: account.webRoots.includes(normalized),
        wordpress: type === 'WP',
        version: version || null,
        configLocation: configLocation || null
      });
    }
    const discovery = { accountId: account.id, scannedAt: new Date().toISOString(), projects, missingRoots };
    this.discoveries.set(account.id, discovery);
    return discovery;
  }

  // Everything Brain Press needs to know about one remote site. The database
  // password is kept inside the main process and never returned to the window.
  async inspectInternal(account, remotePath, session) {
    const sitePath = assertPathInAccount(account, remotePath);
    // Discovery tells which sub-folders are separate sites to leave out of a
    // root pull, so it is refreshed if this session has not scanned yet.
    const discovery = this.discoveries.get(account.id) || await this.discoverWith(account, session);
    const known = discovery?.projects.find((project) => project.path === sitePath);
    const configLocation = known?.configLocation === 'parent' ? 'parent' : 'site';
    const configText = (await session.runScript(scripts.readConfigScript(sitePath, configLocation))).stdout;
    const config = parseWpConfig(configText);
    if (config.multisite) throw new Error('This is a WordPress multisite network. Brain Press currently syncs single sites only.');
    const stats = parseStats((await session.runScript(scripts.databaseInfoScript(config, config.tablePrefix))).stdout);
    if (!stats.siteUrl) throw new Error(`The ${config.tablePrefix}options table has no siteurl. Check the table prefix in wp-config.php.`);
    const sizes = Object.fromEntries(tabbedRows((await session.runScript(scripts.sizeScript(sitePath))).stdout)
      .map(([label, value]) => [label, Number(value) || 0]));
    const phpRows = Object.fromEntries(tabbedRows((await session.runScript(scripts.phpVersionScript(sitePath))).stdout));
    const cliMinor = (phpRows.CLI || '').match(/^(\d+\.\d+)/)?.[1] || null;
    const php = {
      web: scripts.phpMinorFromHandler(phpRows.HANDLER),
      cli: phpRows.CLI || null,
      handler: phpRows.HANDLER || null
    };
    php.minor = php.web || cliMinor;
    const warnings = [];
    if (stats.home && comparableUrl(stats.home) !== comparableUrl(stats.siteUrl)) {
      throw new Error(`This site's WordPress Address (${stats.siteUrl}) and Site Address (${stats.home}) differ. Brain Press supports sites where they match.`);
    }
    if (stats.tables?.other > 0) {
      warnings.push(`The database is shared with ${stats.tables.other} other table(s). Brain Press only reads and writes tables starting with ${config.tablePrefix}.`);
    }
    const children = discovery?.projects.filter((project) => project.wordpress && project.path.startsWith(`${sitePath}/`)).map((project) => project.path) || [];
    if (children.length) {
      warnings.push(`${children.length} other WordPress site(s) live inside this folder and will be left out: ${children.map((child) => child.split('/').pop()).join(', ')}.`);
    }
    return { sitePath, configText, config, stats, sizes, warnings, children, php, siteUrl: stats.home || stats.siteUrl };
  }

  // The bundled PHP a pulled copy should use: the server's version when it is
  // bundled, otherwise the default (with a note for the pull dialog).
  localPhpFor(inspection) {
    const wanted = inspection.php?.minor;
    const bundled = wanted && this.runtime.resolvePhpRuntime?.(wanted);
    const fallback = this.runtime.defaultPhpRuntime?.();
    return { minor: bundled?.minor || fallback?.minor || null, matches: Boolean(bundled) };
  }

  publicInspection(account, inspection) {
    return {
      accountId: account.id,
      path: inspection.sitePath,
      name: inspection.sitePath.split('/').pop(),
      url: inspection.siteUrl,
      database: inspection.config.database,
      tablePrefix: inspection.config.tablePrefix,
      serverVersion: inspection.stats.serverVersion,
      posts: inspection.stats.posts?.count ?? null,
      databaseBytes: inspection.stats.tables?.bytes ?? null,
      totalKb: inspection.sizes.TOTAL ?? null,
      uploadsKb: inspection.sizes.UPLOADS ?? null,
      php: { web: inspection.php.web, cli: inspection.php.cli, handler: inspection.php.handler, local: this.localPhpFor(inspection) },
      warnings: inspection.warnings
    };
  }

  async inspect(accountId, remotePath) {
    const account = this.account(accountId);
    return this.pool.run(account, async (session) => this.publicInspection(account, await this.inspectInternal(account, remotePath, session)));
  }

  // True while any pull, push, refresh or restore is still running, so the app
  // does not quit to install an update in the middle of one.
  busy() {
    return this.siteLocks.size > 0;
  }

  lockSite(siteId, operation) {
    if (this.siteLocks.has(siteId)) return Promise.reject(new Error('Another pull or push is already running for this site.'));
    this.siteLocks.add(siteId);
    return Promise.resolve().then(operation).finally(() => this.siteLocks.delete(siteId));
  }

  transferDirectory() {
    const directory = path.join(this.paths.cache, 'transfers', crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  }

  localBackupPath(siteId, label) {
    const directory = path.join(this.paths.backups, siteId);
    fs.mkdirSync(directory, { recursive: true });
    return path.join(directory, `${stamp()}-${label}.sql.gz`);
  }

  pruneLocalBackups(siteId) {
    const directory = path.join(this.paths.backups, siteId);
    if (!fs.existsSync(directory)) return;
    const files = fs.readdirSync(directory).filter((name) => name.endsWith('.sql.gz')).sort();
    for (const name of files.slice(0, Math.max(0, files.length - LOCAL_BACKUPS_KEPT))) {
      fs.rmSync(path.join(directory, name), { force: true });
    }
  }

  async downloadTo(session, script, filePath, progress, label) {
    let received = 0;
    let lastReport = 0;
    await session.runScript(script, {
      stdout: fs.createWriteStream(filePath),
      onStdoutBytes: (bytes) => {
        received += bytes;
        if (received - lastReport > 1024 * 1024) {
          lastReport = received;
          progress(label, received);
        }
      }
    });
    progress(label, received);
    return received;
  }

  async extractSiteArchive(archivePath, folderPath) {
    const rejected = [];
    await tar.x({
      file: archivePath,
      cwd: folderPath,
      strict: true,
      preservePaths: false,
      filter: (entryPath, entry) => {
        const relative = entryPath.replace(/^(\.\/)+/, '');
        if (!relative || relative === '.') return false;
        const top = relative.split('/')[0];
        if (!relative.includes('/') && NEVER_SYNC_ROOT.has(top)) return false;
        if (top === '.git') return false;
        const type = entry.type;
        if (!['File', 'OldFile', 'ContiguousFile', 'Directory'].includes(type)) {
          rejected.push(relative);
          return false;
        }
        return true;
      }
    });
    return { skippedLinks: rejected.length };
  }

  // Downloads the site's files and database from the server into a local site.
  // With `site`, refreshes that existing local copy instead of creating one.
  async pullInto({ account, session, inspection, folderPath, database, localUrl, includeFiles, includeUploads, progress }) {
    const transfer = this.transferDirectory();
    try {
      let skippedLinks = 0;
      if (includeFiles) {
        progress('Downloading site files', 0);
        const archivePath = path.join(transfer, 'files.tar.gz');
        const excludes = inspection.children.map((child) => `./${child.slice(inspection.sitePath.length + 1)}`);
        if (!includeUploads) excludes.push('./wp-content/uploads');
        await this.downloadTo(session, scripts.archiveScript(inspection.sitePath, { excludes }), archivePath, progress, 'Downloading site files');
        progress('Unpacking site files', null);
        ({ skippedLinks } = await this.extractSiteArchive(archivePath, folderPath));
        fs.rmSync(archivePath, { force: true });
      }
      progress('Exporting the server database', 0);
      const dumpPath = path.join(transfer, 'database.sql.gz');
      await this.downloadTo(session, scripts.dumpScript(inspection.config, inspection.config.tablePrefix), dumpPath, progress, 'Downloading the database');
      progress('Importing the database locally', null);
      await this.runtime.database.dropAllTables(database);
      await this.runtime.database.importDatabase(database, dumpPath);
      progress('Rewriting site URLs for local use', null);
      const rewrite = buildUrlRewrite({ from: inspection.siteUrl, to: localUrl, matchWww: true });
      await this.runtime.wpcli.rewriteUrls(folderPath, rewrite);
      return { dumpPath, skippedLinks, transfer };
    } catch (error) {
      fs.rmSync(transfer, { recursive: true, force: true });
      throw error;
    }
  }

  async pull({ accountId, remotePath, name, includeUploads = true, workspacePath, onProgress = () => {} }) {
    const account = this.account(accountId);
    const progress = (message, bytes) => onProgress({ phase: 'pull', message, bytes });
    return this.pool.run(account, async (session) => {
      progress('Reading the site configuration on the server', null);
      const inspection = await this.inspectInternal(account, remotePath, session);
      const reservation = await this.siteManager.reserve({ workspacePath, name: name || inspection.sitePath.split('/').pop() });
      let transfer;
      try {
        const localUrl = reservation.url;
        // Written first: the server copy of wp-config.php is never unpacked, and
        // WP-CLI needs this one to rewrite URLs in the imported database.
        fs.writeFileSync(path.join(reservation.folderPath, 'wp-config.php'), adaptWpConfigForLocal(inspection.configText, {
          database: reservation.credentials.database,
          user: reservation.credentials.user,
          password: reservation.credentials.password,
          host: reservation.credentials.host,
          port: reservation.credentials.port,
          url: localUrl
        }));
        const pulled = await this.pullInto({
          account, session, inspection, folderPath: reservation.folderPath, database: reservation.credentials.database,
          localUrl, includeFiles: true, includeUploads, progress
        });
        transfer = pulled.transfer;
        const version = (fs.readFileSync(path.join(reservation.folderPath, 'wp-includes', 'version.php'), 'utf8')
          .match(/\$wp_version\s*=\s*'([^']+)'/) || [])[1] || null;
        const pulledAt = new Date().toISOString();
        const site = this.siteManager.finalize(reservation, {
          wordpressVersion: version,
          tablePrefix: inspection.config.tablePrefix,
          phpVersion: this.localPhpFor(inspection).minor,
          remote: {
            wordpressVersion: version,
            phpVersion: inspection.php.minor,
            accountId: account.id,
            host: account.host,
            username: account.username,
            path: inspection.sitePath,
            url: parseSiteUrl(inspection.siteUrl).normalized,
            tablePrefix: inspection.config.tablePrefix,
            includeUploads,
            pulledAt,
            baseline: baselineFrom(inspection.stats),
            history: [{ id: stamp(), type: 'pull', at: pulledAt, message: `Pulled from ${account.label}` }]
          }
        });
        const snapshot = this.localBackupPath(site.id, 'server-at-pull');
        fs.renameSync(pulled.dumpPath, snapshot);
        progress('Pull complete', null);
        return { site, warnings: [...inspection.warnings, ...(pulled.skippedLinks ? [`${pulled.skippedLinks} symbolic link(s) on the server were skipped.`] : [])] };
      } catch (error) {
        await this.siteManager.discard(reservation);
        throw error;
      } finally {
        if (transfer) fs.rmSync(transfer, { recursive: true, force: true });
      }
    });
  }

  // Replaces the local copy with the current server version. The local
  // database is backed up first; local wp-config.php is kept.
  async refresh(site, { includeFiles = true, includeUploads = site.remote?.includeUploads !== false, onProgress = () => {} } = {}) {
    const account = this.accountForSite(site);
    const progress = (message, bytes) => onProgress({ phase: 'refresh', message, bytes });
    return this.lockSite(site.id, () => this.pool.run(account, async (session) => {
      progress('Reading the site configuration on the server', null);
      const inspection = await this.inspectInternal(account, site.remote.path, session);
      if (inspection.config.tablePrefix !== site.database.tablePrefix) {
        throw new Error(`The server now uses table prefix ${inspection.config.tablePrefix}, but this local copy uses ${site.database.tablePrefix}. Pull it again as a new site.`);
      }
      progress('Backing up the local database', null);
      const localBackup = this.localBackupPath(site.id, 'local-before-refresh');
      await this.runtime.database.exportDatabase(site.database.name, localBackup);
      const wasRunning = this.runtime.php.getSiteStatus(site.id).running;
      if (wasRunning) await this.siteManager.stop(site);
      let pulled;
      try {
        pulled = await this.pullInto({
          account, session, inspection, folderPath: site.folderPath, database: site.database.name,
          localUrl: localSiteUrl(site), includeFiles, includeUploads, progress
        });
        fs.renameSync(pulled.dumpPath, this.localBackupPath(site.id, 'server-at-refresh'));
      } finally {
        if (pulled?.transfer) fs.rmSync(pulled.transfer, { recursive: true, force: true });
        if (wasRunning) await this.siteManager.start(site).catch(() => {});
      }
      this.pruneLocalBackups(site.id);
      const at = new Date().toISOString();
      const updated = this.siteManager.updateConfig(site, (config) => {
        config.remote.baseline = baselineFrom(inspection.stats);
        config.remote.phpVersion = inspection.php.minor;
        if (includeFiles) {
          const refreshedVersion = readWordPressVersion(site.folderPath);
          if (refreshedVersion) config.wordpressVersion = config.remote.wordpressVersion = refreshedVersion;
        }
        config.remote.pulledAt = at;
        config.remote.history = [{ id: stamp(), type: 'refresh', at, message: includeFiles ? 'Refreshed files and database from the server' : 'Refreshed the database from the server', localBackup: path.basename(localBackup) }, ...(config.remote.history || [])].slice(0, HISTORY_LIMIT);
      });
      progress('Refresh complete', null);
      return { site: updated, warnings: inspection.warnings };
    }));
  }

  confirmationText(site) {
    return site.remote.path.split('/').pop();
  }

  async pushPreview(site) {
    const account = this.accountForSite(site);
    return this.pool.run(account, async (session) => {
      const inspection = await this.inspectInternal(account, site.remote.path, session);
      return {
        accountLabel: account.label,
        remotePath: site.remote.path,
        remoteUrl: site.remote.url,
        localUrl: localSiteUrl(site),
        confirmationText: this.confirmationText(site),
        drift: describeDrift(site.remote.baseline, inspection.stats),
        warnings: inspection.warnings,
        prefixMismatch: inspection.config.tablePrefix !== site.database.tablePrefix
      };
    });
  }

  pushPaths(site, scopes) {
    const exists = (relative) => fs.existsSync(path.join(site.folderPath, relative));
    const paths = [];
    if (scopes.themes) paths.push('wp-content/themes');
    if (scopes.plugins) paths.push('wp-content/plugins', 'wp-content/mu-plugins');
    if (scopes.uploads) paths.push('wp-content/uploads');
    if (scopes.core) {
      for (const entry of fs.readdirSync(site.folderPath)) {
        if (entry === 'wp-content' || NEVER_SYNC_ROOT.has(entry) || NEVER_PUSH_ANYWHERE.has(entry) || entry === 'README.md') continue;
        paths.push(entry);
      }
      paths.push('wp-content/index.php', 'wp-content/languages');
    }
    return [...new Set(paths)].filter(exists);
  }

  async buildFilesArchive(site, paths, archivePath) {
    await tar.c({
      gzip: true,
      file: archivePath,
      cwd: site.folderPath,
      portable: true,
      filter: (entryPath) => {
        const segments = entryPath.replace(/^(\.\/)+/, '').split('/');
        if (segments.some((segment) => NEVER_PUSH_ANYWHERE.has(segment))) return false;
        // Brain Press's one-time login plugin and token stay on this computer.
        if (isLocalOnlyFile(entryPath)) return false;
        if (segments[0] === 'wp-content' && ['cache', 'upgrade'].includes(segments[1])) return false;
        return !/\.log$/i.test(segments[segments.length - 1]);
      }
    }, paths);
  }

  // `serverTables` are the site's tables as the server spells them; local
  // MariaDB on Windows lower-cases table names, the server may not.
  async buildDatabaseFile(site, rewrite, outputPath, { prefix, serverTables = [] }) {
    await this.runtime.database.start();
    const exported = `${outputPath}.raw.sql`;
    await this.runtime.wpcli.rewriteUrls(site.folderPath, rewrite, { exportPath: exported });
    const tableName = serverTableNamer(prefix, serverTables);
    await pipeline(fs.createReadStream(exported), new MysqlCompatTransform({ tableName }), zlib.createGzip(), fs.createWriteStream(outputPath));
    fs.rmSync(exported, { force: true });
  }

  async uploadVerified(session, localPath, remotePath, progress, label) {
    let sent = 0;
    let lastReport = 0;
    await session.upload(localPath, remotePath, {
      onBytes: (bytes) => {
        sent += bytes;
        if (sent - lastReport > 1024 * 1024) {
          lastReport = sent;
          progress(label, sent);
        }
      }
    });
    const reported = Object.fromEntries(tabbedRows((await session.runScript(scripts.verifyUploadScript(remotePath))).stdout));
    const size = fs.statSync(localPath).size;
    if (Number(reported.SIZE) !== size) {
      throw new Error(`The upload of ${path.basename(localPath)} was incomplete (${reported.SIZE ?? 0} of ${size} bytes arrived). Nothing was changed on the server.`);
    }
    if (reported.SHA256 && reported.SHA256 !== await sha256File(localPath)) {
      throw new Error(`The upload of ${path.basename(localPath)} was corrupted in transit. Nothing was changed on the server.`);
    }
  }

  async push(site, { scopes = {}, confirmation, acknowledgeDrift = false, target = 'dev', onProgress = () => {} } = {}) {
    const resolved = this.targetForSite(site, target);
    if (resolved.transport === 'connector') {
      return this.pushToLive(site, { scopes, confirmation, acknowledgeDrift, onProgress });
    }
    // Both the dev server and an SSH live target push the same way; they differ
    // only in which account/folder they go to and where the history is kept.
    return this.sshPush(site, {
      account: resolved.account,
      link: resolved.link,
      configKey: target === 'live' ? 'liveTarget' : 'remote',
      scopes, confirmation, acknowledgeDrift, onProgress
    });
  }

  async sshPush(site, { account, link, configKey, scopes = {}, confirmation, acknowledgeDrift = false, onProgress = () => {} }) {
    const selected = Object.fromEntries(PUSH_SCOPES.map((scope) => [scope, Boolean(scopes[scope])]));
    if (!Object.values(selected).some(Boolean)) throw new Error('Choose at least one part of the site to push.');
    const confirmText = link.path.split('/').pop();
    if (String(confirmation || '').trim() !== confirmText) {
      throw new Error(`Type ${confirmText} to confirm the push.`);
    }
    const progress = (message, bytes) => onProgress({ phase: 'push', message, bytes });
    return this.lockSite(site.id, () => this.pool.run(account, async (session) => {
      progress('Checking the server for changes since your last sync', null);
      const inspection = await this.inspectInternal(account, link.path, session);
      if (inspection.config.tablePrefix !== site.database.tablePrefix) {
        throw new Error(`The server uses table prefix ${inspection.config.tablePrefix}, but this local copy uses ${site.database.tablePrefix}. Nothing was pushed.`);
      }
      const drift = describeDrift(link.baseline, inspection.stats);
      if (selected.database && drift.length && !acknowledgeDrift) {
        throw new Error(`The live database changed since your last sync, and pushing the database would overwrite it:\n${drift.join('\n')}`);
      }

      const transfer = this.transferDirectory();
      const operation = stamp();
      const remoteUploads = [];
      let databaseBuild = null;
      try {
        const paths = selected.themes || selected.plugins || selected.uploads || selected.core ? this.pushPaths(site, selected) : [];
        let filesRemote = null;
        let databaseRemote = null;
        const databaseFile = path.join(transfer, 'database.sql.gz');

        // The database export (WP-CLI and the local server) and the file archive
        // (tar) use different tools and separate files, so the export runs while
        // the files are packed and uploaded instead of waiting its turn.
        if (selected.database) {
          progress('Preparing the database for the server', null);
          databaseBuild = this.buildDatabaseFile(site, buildUrlRewrite({ from: localSiteUrl(site), to: link.url }), databaseFile, {
            prefix: inspection.config.tablePrefix,
            serverTables: inspection.stats.tableNames
          });
          // Awaited below; this keeps an early failure from being reported as an
          // unhandled rejection while the files are still being packed.
          databaseBuild.catch(() => {});
        }

        if (paths.length) {
          progress('Packing local files', null);
          const archive = path.join(transfer, 'files.tar.gz');
          await this.buildFilesArchive(site, paths, archive);
          filesRemote = `${REMOTE_ROOT}/tmp/${operation}-files.tar.gz`;
          remoteUploads.push(filesRemote);
          progress('Uploading files', 0);
          await this.uploadVerified(session, archive, filesRemote, progress, 'Uploading files');
        }
        if (databaseBuild) {
          await databaseBuild;
          databaseRemote = `${REMOTE_ROOT}/tmp/${operation}-database.sql.gz`;
          remoteUploads.push(databaseRemote);
          progress('Uploading the database', 0);
          await this.uploadVerified(session, databaseFile, databaseRemote, progress, 'Uploading the database');
        }
        if (!filesRemote && !databaseRemote) throw new Error('Nothing in the selected parts exists locally, so there is nothing to push.');

        const key = remoteProjectKey(link.path);
        const backupDir = `${REMOTE_ROOT}/backups/${key}/${operation}`;
        progress('Backing up the server, then applying your changes', null);
        let applied;
        try {
          applied = Object.fromEntries(tabbedRows((await session.runScript(scripts.applyScript({
            sitePath: link.path,
            backupDir,
            paths,
            filesArchive: filesRemote,
            databaseFile: databaseRemote,
            db: inspection.config,
            prefix: inspection.config.tablePrefix,
            projectBackupRoot: `${REMOTE_ROOT}/backups/${key}`
          }))).stdout));
        } catch (error) {
          // Exit codes 76 and 77 come after the server backup was taken, so the
          // history gets an entry whose Restore button puts the server back.
          if (error instanceof RemoteCommandError && [76, 77].includes(error.code)) {
            this.recordFailedPush(site, { operation, scopes: PUSH_SCOPES.filter((scope) => selected[scope]), account, configKey });
          }
          throw error;
        }

        let localCopy = null;
        if (selected.database) {
          progress('Saving a local copy of the server backup', null);
          localCopy = this.localBackupPath(site.id, 'server-before-push');
          await session.exec(`cd "$HOME" && cat '${backupDir}/db.sql.gz'`, { stdout: fs.createWriteStream(localCopy) });
          this.pruneLocalBackups(site.id);
        }
        const after = parseStats((await session.runScript(scripts.databaseInfoScript(inspection.config, inspection.config.tablePrefix))).stdout);
        const warnings = [...inspection.warnings];
        if (selected.database && applied.SITEURL && comparableUrl(applied.SITEURL) !== comparableUrl(link.url)) {
          warnings.push(`After the push the server reports its URL as ${applied.SITEURL}, not ${link.url}.`);
        }
        const at = new Date().toISOString();
        const parts = PUSH_SCOPES.filter((scope) => selected[scope]);
        const label = account.label;
        const updated = this.siteManager.updateConfig(site, (config) => {
          const record = config[configKey] || (config[configKey] = {});
          record.baseline = baselineFrom(after);
          record.lastPushedAt = at;
          if (selected.core) record.wordpressVersion = config.wordpressVersion;
          record.history = [{
            id: operation,
            type: 'push',
            at,
            scopes: parts,
            remoteBackup: operation,
            backupRoot: REMOTE_ROOT,
            localBackup: localCopy ? path.basename(localCopy) : null,
            message: `Pushed ${parts.join(', ')} to ${label}`
          }, ...(record.history || [])].slice(0, HISTORY_LIMIT);
        });
        progress('Push complete', null);
        return { site: updated, backup: operation, warnings };
      } finally {
        // Let a still-running export finish before its working folder is
        // removed, or Windows refuses to delete the file it is writing.
        if (databaseBuild) await databaseBuild.catch(() => {});
        fs.rmSync(transfer, { recursive: true, force: true });
        if (remoteUploads.length) await session.runScript(scripts.removeFilesScript(remoteUploads)).catch(() => {});
      }
    }));
  }

  // ---- No-SSH push to a live target, via the connector over FTPS + HTTPS.

  connectorSourcePath() {
    return path.join(__dirname, '..', '..', 'server', 'connector', 'brainpress-connector.php');
  }

  connectorFor(account, remoteDir, liveUrl) {
    const password = this.runtime.credentialStore.get(account.credentialId);
    const secret = this.runtime.credentialStore.get(account.connectorSecretId);
    if (!secret) throw new Error('This live account is missing its connector secret. Re-save it in Settings.');
    return new ConnectorClient({
      url: `${liveUrl}/${CONNECTOR_BASENAME}`,
      secret,
      ftp: {
        host: account.host,
        port: account.ftpPort,
        user: account.username,
        password,
        transfer: account.transfer || (account.ftpSecure === false ? 'ftp' : 'ftps'),
        secure: account.ftpSecure !== false,
        remoteDir
      }
    });
  }

  // The connector reports plain counts; shape them like a server baseline so the
  // same drift check can run.
  connectorBaseline(stats) {
    if (!stats) return null;
    return {
      posts: { count: Number(stats.posts) || 0, lastModified: '' },
      comments: { count: Number(stats.comments) || 0, lastDate: '' },
      users: Number(stats.users) || 0,
      recordedAt: new Date().toISOString()
    };
  }

  async pushToLive(site, { scopes = {}, confirmation, acknowledgeDrift = false, onProgress = () => {} } = {}) {
    const { account, link } = this.targetForSite(site, 'live');
    const selected = Object.fromEntries(PUSH_SCOPES.map((scope) => [scope, Boolean(scopes[scope])]));
    if (!Object.values(selected).some(Boolean)) throw new Error('Choose at least one part of the site to push.');
    const confirmText = link.path.split('/').pop();
    if (String(confirmation || '').trim() !== confirmText) {
      throw new Error(`Type ${confirmText} to confirm the live push.`);
    }
    const progress = (message, bytes) => onProgress({ phase: 'push', message, bytes });
    const WORK = 'bp-brainpress-work';
    return this.lockSite(site.id, async () => {
      const connector = this.connectorFor(account, link.path, link.url);
      const transfer = this.transferDirectory();
      const op = stamp();
      let deployed = false;
      try {
        progress('Uploading the connector to the live site', null);
        await connector.deploy(this.connectorSourcePath());
        deployed = true;

        progress('Reading the live site', null);
        const ping = await connector.ping();
        if (ping.prefix !== site.database.tablePrefix) {
          throw new Error(`The live site uses table prefix ${ping.prefix}, but this local copy uses ${site.database.tablePrefix}. Nothing was pushed.`);
        }
        const drift = describeDrift(link.baseline, this.connectorBaseline(ping.stats));
        if (selected.database && drift.length && !acknowledgeDrift) {
          throw new Error(`The live database may have changed since your last sync, and pushing it would overwrite those changes:\n${drift.join('\n')}`);
        }

        progress('Backing up the live site', null);
        await connector.backup(`${WORK}/backup-${op}`);
        if (selected.database) {
          const localCopy = this.localBackupPath(site.id, 'live-before-push');
          try {
            await connector.downloadFile(`${WORK}/backup-${op}/db.sql.gz`, localCopy);
            this.pruneLocalBackups(site.id);
          } catch { /* a missing local copy is not fatal to the push */ }
        }

        const paths = (selected.themes || selected.plugins || selected.uploads || selected.core) ? this.pushPaths(site, selected) : [];
        if (paths.length) {
          progress('Packing local files', null);
          const archive = path.join(transfer, 'files.tar.gz');
          await this.buildFilesArchive(site, paths, archive);
          progress('Uploading files', 0);
          await connector.uploadFile(archive, `${WORK}/${op}-files.tar.gz`);
          progress('Applying files on the live site', null);
          await connector.extractFiles(`${WORK}/${op}-files.tar.gz`);
        }
        if (selected.database) {
          progress('Preparing the database for the live site', null);
          const databaseFile = path.join(transfer, 'database.sql.gz');
          await this.buildDatabaseFile(site, buildUrlRewrite({ from: localSiteUrl(site), to: link.url }), databaseFile, {
            prefix: ping.prefix,
            serverTables: ping.tables
          });
          progress('Uploading the database', 0);
          await connector.uploadFile(databaseFile, `${WORK}/${op}-database.sql.gz`);
          progress('Importing the database on the live site', null);
          await connector.importDatabase(`${WORK}/${op}-database.sql.gz`);
        }
        if (!paths.length && !selected.database) {
          throw new Error('Nothing in the selected parts exists locally, so there is nothing to push.');
        }

        const after = await connector.ping().catch(() => null);
        const at = new Date().toISOString();
        const parts = PUSH_SCOPES.filter((scope) => selected[scope]);
        const warnings = [];
        if (selected.database && after?.stats?.siteUrl && comparableUrl(after.stats.siteUrl) !== comparableUrl(link.url)) {
          warnings.push(`After the push the live site reports its URL as ${after.stats.siteUrl}, not ${link.url}.`);
        }
        const updated = this.siteManager.updateConfig(site, (config) => {
          config.liveTarget.baseline = this.connectorBaseline(after?.stats) || config.liveTarget.baseline || null;
          config.liveTarget.lastPushedAt = at;
          config.liveTarget.history = [{
            id: op, type: 'push-live', at, scopes: parts,
            message: `Pushed ${parts.join(', ')} to live (${account.label})`
          }, ...(config.liveTarget.history || [])].slice(0, HISTORY_LIMIT);
        });
        progress('Live push complete', null);
        return { site: updated, backup: op, warnings };
      } finally {
        fs.rmSync(transfer, { recursive: true, force: true });
        // Always take the connector and its secret off the live site.
        if (deployed) await connector.remove().catch(() => {});
      }
    });
  }

  // What the publish dialog needs: the folder's state, cPanel's domains (for
  // the live URL), and whether Brain Press can create a database itself.
  async publishTargets(accountId, remotePath) {
    const account = this.account(accountId);
    const sitePath = remotePath ? assertPathInAccount(account, remotePath) : null;
    return this.pool.run(account, (session) => this.publishTargetsWith(account, session, sitePath));
  }

  async publishTargetsWith(account, session, sitePath) {
    const rows = Object.fromEntries(tabbedRows((await session.runScript(scripts.publishTargetsScript(sitePath))).stdout)
      .map(([label, ...values]) => [label, values.join('\t')]));
    let domains = [];
    try {
      domains = parseDomainRoots(uapiData(rows.DOMAINS, 'list the domains'), rows.HOME);
    } catch {}
    let database = null;
    try {
      const data = uapiData(rows.MYSQL, 'read the database rules');
      database = {
        prefix: String(data?.prefix || ''),
        maxDatabase: Number(data?.max_database_name_length) || 64,
        maxUser: Number(data?.max_username_length) || 32
      };
    } catch {}
    return {
      accountId: account.id,
      webRoots: account.webRoots,
      path: sitePath,
      folderState: rows.STATE || null,
      domains,
      suggestedUrl: sitePath ? suggestLiveUrl(domains, sitePath) : null,
      canCreateDatabase: Boolean(database),
      databaseRules: database
    };
  }

  publishPaths(site) {
    return fs.readdirSync(site.folderPath)
      .filter((entry) => !NEVER_SYNC_ROOT.has(entry) && !NEVER_PUSH_ANYWHERE.has(entry) && entry !== 'README.md');
  }

  async createCpanelDatabase(session, site, rules) {
    const name = databaseNameFor(site, rules);
    const password = databasePassword();
    const run = async (fn, args, action) => uapiData((await session.runScript(scripts.uapiScript('Mysql', fn, args))).stdout, action);
    await run('create_database', { name }, `create the database ${name}`);
    const created = { database: name, user: name, password, connection: parseDbHost(this.publishDatabaseHost) };
    try {
      // uapi takes the password as an argument; it is used only by this one
      // database user and is written to the site's wp-config.php anyway.
      await run('create_user', { name, password }, `create the database user ${name}`);
      try {
        await run('set_privileges_on_database', { user: name, database: name, privileges: 'ALL PRIVILEGES' }, 'grant the user access');
      } catch {
        await run('set_privileges_on_database', { user: name, database: name, privileges: 'SELECT,INSERT,UPDATE,DELETE,CREATE,DROP,ALTER,INDEX,REFERENCES' }, 'grant the user access');
      }
    } catch (error) {
      await this.dropCpanelDatabase(session, created);
      throw error;
    }
    return created;
  }

  async dropCpanelDatabase(session, created) {
    for (const [fn, args] of [['delete_user', { name: created.user }], ['delete_database', { name: created.database }]]) {
      await session.runScript(scripts.uapiScript('Mysql', fn, args)).catch(() => {});
    }
  }

  // Puts a site made on this computer onto cPanel for the first time and links
  // it, so later changes go through the normal push. The target must be a new
  // or empty folder inside the account's web folders, and the database must
  // have no tables with the site's prefix: nothing existing is overwritten.
  async publish(site, { accountId, path: remotePath, url, database = { mode: 'create' }, confirmation, onProgress = () => {} } = {}) {
    if (site.remote) throw new Error(`${site.name} is already linked to ${site.remote.path}. Use Push to update it.`);
    const account = this.account(accountId);
    const sitePath = assertPathInAccount(account, remotePath);
    if (!sitePath.split('/').every((segment) => SAFE_SEGMENT.test(segment))) {
      throw new Error('Folder names can use letters, numbers, dots, hyphens, and underscores.');
    }
    const live = parseSiteUrl(url);
    if (!live.segments.every((segment) => SAFE_SEGMENT.test(segment))) throw new Error('The live URL path can use letters, numbers, dots, hyphens, and underscores.');
    const folderName = sitePath.split('/').pop();
    if (String(confirmation || '').trim() !== folderName) throw new Error(`Type ${folderName} to confirm the publish.`);
    const localConfigText = fs.readFileSync(path.join(site.folderPath, 'wp-config.php'), 'utf8');
    const prefix = parseWpConfig(localConfigText).tablePrefix;
    if (database.mode === 'existing') {
      for (const field of ['name', 'user', 'password']) {
        if (!String(database[field] || '')) throw new Error('Enter the database name, user, and password from cPanel.');
      }
      if (!/^[A-Za-z0-9_]+$/.test(database.name) || !/^[A-Za-z0-9_.-]+$/.test(database.user)) throw new Error('That database name or user does not look like a cPanel one.');
    }
    const progress = (message, bytes) => onProgress({ phase: 'publish', message, bytes });

    return this.lockSite(site.id, () => this.pool.run(account, async (session) => {
      progress('Checking the folder on the server', null);
      const targets = await this.publishTargetsWith(account, session, sitePath);
      const refusals = {
        nonempty: `${sitePath} already has files in it. Brain Press publishes only into a new or empty folder, so nothing on the server is overwritten.`,
        notdir: `${sitePath} is a file on the server, not a folder.`,
        noparent: `The folder that should contain ${folderName} does not exist on the server.`,
        symlink: `Part of ${sitePath} is a symbolic link. Brain Press does not publish through links.`
      };
      if (!['missing', 'empty'].includes(targets.folderState)) throw new Error(refusals[targets.folderState] || `Brain Press could not check ${sitePath} on the server.`);
      if (database.mode !== 'existing' && !targets.canCreateDatabase) {
        throw new Error('Brain Press cannot create databases on this account over SSH. Create one in cPanel (MySQL Databases) and choose "Use an existing database".');
      }

      const transfer = this.transferDirectory();
      const operation = stamp();
      const remoteUploads = [];
      let created = null;
      try {
        progress('Packing local files', null);
        const archive = path.join(transfer, 'files.tar.gz');
        await this.buildFilesArchive(site, this.publishPaths(site), archive);
        progress('Preparing the database for the server', null);
        const databaseFile = path.join(transfer, 'database.sql.gz');
        await this.buildDatabaseFile(site, buildUrlRewrite({ from: localSiteUrl(site), to: live.normalized }), databaseFile, { prefix });
        const htaccessFile = path.join(transfer, 'htaccess');
        fs.writeFileSync(htaccessFile, wordpressHtaccess(live.segments.join('/')));

        const upload = async (localPath, label) => {
          const remote = `${REMOTE_ROOT}/tmp/${operation}-${path.basename(localPath)}`;
          remoteUploads.push(remote);
          progress(label, 0);
          await this.uploadVerified(session, localPath, remote, progress, label);
          return remote;
        };
        const filesRemote = await upload(archive, 'Uploading files');
        const databaseRemote = await upload(databaseFile, 'Uploading the database');
        const htaccessRemote = await upload(htaccessFile, 'Uploading .htaccess');

        if (database.mode !== 'existing') {
          progress('Creating the database in cPanel', null);
          created = await this.createCpanelDatabase(session, site, targets.databaseRules);
        }
        const db = created || { database: database.name, user: database.user, password: database.password, connection: parseDbHost(this.publishDatabaseHost) };
        const configFile = path.join(transfer, 'wp-config.php');
        fs.writeFileSync(configFile, adaptWpConfigForServer(localConfigText, {
          database: db.database,
          user: db.user,
          password: db.password,
          host: this.publishDatabaseHost,
          url: live.normalized,
          salts: Array.from({ length: 8 }, () => crypto.randomBytes(48).toString('base64'))
        }), { mode: 0o600 });
        const configRemote = await upload(configFile, 'Uploading wp-config.php');
        fs.rmSync(configFile, { force: true });

        progress('Publishing on the server', null);
        const published = Object.fromEntries(tabbedRows((await session.runScript(scripts.publishScript({
          sitePath, filesArchive: filesRemote, configFile: configRemote, htaccessFile: htaccessRemote, databaseFile: databaseRemote, db, prefix
        }))).stdout));
        const after = parseStats((await session.runScript(scripts.databaseInfoScript(db, prefix))).stdout);
        const phpRows = Object.fromEntries(tabbedRows((await session.runScript(scripts.phpVersionScript(sitePath))).stdout));
        const serverPhp = scripts.phpMinorFromHandler(phpRows.HANDLER) || (phpRows.CLI || '').match(/^(\d+\.\d+)/)?.[1] || null;

        const warnings = [];
        if (published.SITEURL && comparableUrl(published.SITEURL) !== comparableUrl(live.normalized)) {
          warnings.push(`After publishing, the server reports its URL as ${published.SITEURL}, not ${live.normalized}.`);
        }
        if (serverPhp && site.phpVersion && serverPhp !== site.phpVersion) {
          warnings.push(`The server runs PHP ${serverPhp}; this copy runs PHP ${site.phpVersion}.`);
        }
        const at = new Date().toISOString();
        this.discoveries.delete(account.id);
        const updated = this.siteManager.updateConfig(site, (config) => {
          config.remote = {
            wordpressVersion: config.wordpressVersion,
            phpVersion: serverPhp,
            accountId: account.id,
            host: account.host,
            username: account.username,
            path: sitePath,
            url: live.normalized,
            tablePrefix: prefix,
            includeUploads: true,
            publishedAt: at,
            lastPushedAt: at,
            baseline: baselineFrom(after),
            history: [{ id: operation, type: 'publish', at, message: `Published to ${account.label}${created ? ` with new database ${created.database}` : ''}` }]
          };
        });
        progress('Publish complete', null);
        return { site: updated, database: db.database, warnings };
      } catch (error) {
        if (created) await this.dropCpanelDatabase(session, created);
        throw error;
      } finally {
        fs.rmSync(transfer, { recursive: true, force: true });
        if (remoteUploads.length) await session.runScript(scripts.removeFilesScript(remoteUploads)).catch(() => {});
      }
    }));
  }

  recordFailedPush(site, { operation, scopes, account, configKey = 'remote' }) {
    try {
      this.siteManager.updateConfig(site, (config) => {
        const record = config[configKey] || (config[configKey] = {});
        record.history = [{
          id: operation,
          type: 'failed',
          at: new Date().toISOString(),
          scopes,
          remoteBackup: operation,
          backupRoot: REMOTE_ROOT,
          message: `Push of ${scopes.join(', ')} to ${account.label} failed part-way. Restore puts the server back as it was before.`
        }, ...(record.history || [])].slice(0, HISTORY_LIMIT);
      });
    } catch (error) {
      this.logger?.warn('push-failure-not-recorded', { site: site.id, detail: error.message });
    }
  }

  // Puts a server backup made before an earlier push back in place. The current
  // server state is backed up first, so a restore can itself be undone.
  async restore(site, backupId, { confirmation, onProgress = () => {} } = {}) {
    const account = this.accountForSite(site);
    if (!/^\d{8}-\d{6}$/.test(String(backupId))) throw new Error('That backup id is not valid.');
    if (String(confirmation || '').trim() !== this.confirmationText(site)) {
      throw new Error(`Type ${this.confirmationText(site)} to confirm the restore.`);
    }
    const progress = (message, bytes) => onProgress({ phase: 'restore', message, bytes });
    return this.lockSite(site.id, () => this.pool.run(account, async (session) => {
      const key = remoteProjectKey(site.remote.path);
      const entry = (site.remote.history || []).find((item) => item.remoteBackup === backupId);
      const source = `${entry?.backupRoot === REMOTE_ROOT ? REMOTE_ROOT : LEGACY_REMOTE_ROOT}/backups/${key}/${backupId}`;
      const manifest = tabbedRows((await session.runScript(scripts.readManifestScript(source))).stdout);
      const hasDatabase = manifest.some(([marker]) => marker === 'DB');
      const hasFiles = manifest.some(([marker]) => marker === 'FILES');
      const paths = manifest.filter(([marker]) => marker === 'PATH').map(([, entry]) => entry);
      const inspection = await this.inspectInternal(account, site.remote.path, session);
      const operation = stamp();
      progress('Backing up the current server state, then restoring', null);
      await session.runScript(scripts.applyScript({
        sitePath: site.remote.path,
        backupDir: `${REMOTE_ROOT}/backups/${key}/${operation}`,
        paths,
        filesArchive: hasFiles ? `${source}/files.tar.gz` : null,
        databaseFile: hasDatabase ? `${source}/db.sql.gz` : null,
        db: inspection.config,
        prefix: inspection.config.tablePrefix,
        projectBackupRoot: `${REMOTE_ROOT}/backups/${key}`,
        keepBackups: 6
      }));
      const after = parseStats((await session.runScript(scripts.databaseInfoScript(inspection.config, inspection.config.tablePrefix))).stdout);
      const at = new Date().toISOString();
      const updated = this.siteManager.updateConfig(site, (config) => {
        config.remote.baseline = baselineFrom(after);
        config.remote.history = [{ id: operation, type: 'restore', at, remoteBackup: operation, backupRoot: REMOTE_ROOT, message: `Restored the server backup from ${backupId}` }, ...(config.remote.history || [])].slice(0, HISTORY_LIMIT);
      });
      progress('Restore complete', null);
      return { site: updated, backup: operation };
    }));
  }

  close() {
    this.pool.closeAll();
  }
}

module.exports = { LEGACY_REMOTE_ROOT, PUSH_SCOPES, REMOTE_ROOT, SyncManager, databaseNameFor, describeDrift, parseDomainRoots, parseStats, stamp, suggestLiveUrl };
