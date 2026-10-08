const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseManager } = require('../src/runtime/database-manager');
const { RuntimeManager } = require('../src/runtime/runtime-manager');
const { SiteManager } = require('../src/runtime/site-manager');
const { WPCLIManager } = require('../src/runtime/wpcli-manager');
const { buildAccount } = require('../src/remote/accounts');
const { SyncManager } = require('../src/remote/sync-manager');
const { createLoginToken } = require('../src/runtime/site-tools');
const { allocatePort } = require('../src/runtime/ports');
const { findBash, startFakeCpanel, writeFakeUapi } = require('../test-support/fake-cpanel');
const { parseWpConfig } = require('../src/remote/wp-config');

const projectRoot = path.resolve(__dirname, '..');
const runtimeRoot = path.join(projectRoot, 'build', 'runtime');
const manifestPath = path.join(runtimeRoot, 'runtime-manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const wordpressSource = manifest && path.join(runtimeRoot, 'wordpress', manifest.wordpressVersion);
const ready = Boolean(manifest && findBash()
  && fs.existsSync(path.join(runtimeRoot, 'wp-cli', 'wp-cli.phar'))
  && fs.existsSync(path.join(runtimeRoot, 'mariadb', 'bin', 'mariadbd.exe'))
  && fs.existsSync(path.join(wordpressSource || '', 'wp-admin', 'index.php')));

// Awkward on purpose: quotes, #, $, backslash, and spaces must survive every hop.
const REMOTE_DB_PASSWORD = `Pa$$ "w0rd'#\\x y`;
const SSH_PASSWORD = 'cpanel secret #1';

function createTestSafeStorage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
}

function phpString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function sqlString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function remoteWpConfig({ prefix, port }) {
  return `<?php
/** Typical host-generated configuration. */
define( 'DB_NAME', 'cp_shared' );
define( 'DB_USER', 'cp_user' );
define( 'DB_PASSWORD', ${phpString(REMOTE_DB_PASSWORD)} );
define( 'DB_HOST', '127.0.0.1:${port}' );
define( 'DB_CHARSET', 'utf8mb4' );
define( 'DB_COLLATE', '' );
define( 'AUTH_KEY', 'remote-auth-key' );
define( 'FORCE_SSL_ADMIN', true );
define( 'PD_CUSTOM_CONSTANT', 'keep-me' );
$table_prefix = '${prefix}';
define( 'WP_DEBUG', false );
/* That's all, stop editing! Happy publishing. */
if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}
require_once ABSPATH . 'wp-settings.php';
`;
}

function get(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: 30000 }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body }));
    });
    request.once('error', reject);
    request.once('timeout', () => { request.destroy(); reject(new Error('timeout')); });
  });
}

test('pull a cPanel WordPress site, change it locally, push it back, and restore', {
  skip: !ready && 'Needs staged runtimes (npm run prepare:win-runtime) and Git for Windows.',
  timeout: 15 * 60 * 1000
}, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-cpanel-'));
  const home = path.join(tempRoot, 'home', 'account');
  const workspacePath = path.join(tempRoot, 'workspace');
  fs.mkdirSync(path.join(home, 'public_html', 'cgi-bin'), { recursive: true });
  fs.mkdirSync(workspacePath, { recursive: true });
  fs.writeFileSync(path.join(home, 'public_html', 'index.html'), '<h1>Account landing page</h1>');

  // The "host" database uses its own port range so it never races the local one.
  const remoteDb = new DatabaseManager({
    mariadbRoot: path.join(runtimeRoot, 'mariadb'),
    dataPath: path.join(tempRoot, 'remote-mysql'),
    logsPath: path.join(tempRoot, 'remote-logs'),
    rootPassword: 'remote-root',
    port: await allocatePort({ start: 3450, end: 3499 })
  });
  const runtime = new RuntimeManager({
    userDataPath: path.join(tempRoot, 'app data'),
    resourcesPath: projectRoot,
    isPackaged: false,
    safeStorage: createTestSafeStorage()
  });
  let fakeServer;
  let sync;
  context.after(async () => {
    sync?.close();
    await fakeServer?.close();
    await runtime.stopAll().catch(() => {});
    await remoteDb.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  // --- The "server": one database shared by two WordPress sites.
  await remoteDb.start();
  await remoteDb.executeSql([
    'CREATE DATABASE cp_shared CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;',
    `CREATE USER 'cp_user'@'127.0.0.1' IDENTIFIED BY ${sqlString(REMOTE_DB_PASSWORD)};`,
    "GRANT ALL PRIVILEGES ON cp_shared.* TO 'cp_user'@'127.0.0.1';"
  ].join('\n'));
  await runtime.initialize();
  const remoteCli = new WPCLIManager({
    phpExecutable: path.join(runtimeRoot, 'php', 'php.exe'),
    phpIniPath: path.join(runtime.paths.config, 'php.ini'),
    pharPath: path.join(runtimeRoot, 'wp-cli', 'wp-cli.phar'),
    cachePath: path.join(tempRoot, 'remote-wpcli')
  });
  const evalPhp = async (sitePath, code) => {
    const file = path.join(tempRoot, `eval-${crypto.randomBytes(4).toString('hex')}.php`);
    fs.writeFileSync(file, `<?php\n${code}`);
    try {
      return await remoteCli.run(sitePath, ['eval-file', file]);
    } finally {
      fs.rmSync(file, { force: true });
    }
  };
  const readSite = async (sitePath) => JSON.parse(await evalPhp(sitePath, `
    global $wpdb;
    echo wp_json_encode([
      'blogname' => get_option('blogname'),
      'siteurl' => get_option('siteurl'),
      'linked' => $wpdb->get_var("SELECT post_content FROM {$wpdb->posts} WHERE post_title = 'Linked'"),
      'fresh' => $wpdb->get_var("SELECT post_content FROM {$wpdb->posts} WHERE post_title = 'Made locally'"),
      'serialized' => get_option('pd_serialized'),
      'comments' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->comments}"),
      'tables' => $wpdb->get_col($wpdb->prepare('SHOW TABLES LIKE %s', $wpdb->esc_like($wpdb->prefix) . '%')),
      'users' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->users}"),
      'terms' => (int) $wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->terms}")
    ]);`));

  const sites = {};
  for (const [folder, prefix, title] of [['project1', 'wp_', 'Remote One'], ['project10', 'p10_', 'Remote Ten']]) {
    const sitePath = path.join(home, 'public_html', folder);
    fs.cpSync(wordpressSource, sitePath, { recursive: true, filter: (source) => !/^\.(?:brainpress|pressdock)-verified\.json$/.test(path.basename(source)) });
    fs.writeFileSync(path.join(sitePath, 'wp-config.php'), remoteWpConfig({ prefix, port: remoteDb.port }));
    fs.writeFileSync(path.join(sitePath, '.htaccess'), '# host specific rules\nAddHandler application/x-httpd-ea-php84 .php\n');
    await remoteCli.run(sitePath, ['core', 'install', `--url=https://example.test/${folder}`, `--title=${title}`,
      '--admin_user=admin', '--admin_password=admin-pass-123', '--admin_email=admin@example.test', '--skip-email']);
    sites[folder] = sitePath;
  }
  await evalPhp(sites.project1, `
    global $wpdb;
    $content = '<a href="https://example.test/project1/about/">About</a> <a href="https://example.test/project10/">Sibling</a> <!-- wp:pd/block {"url":"https:\\\\/\\\\/example.test\\\\/project1\\\\/x"} /-->';
    $id = wp_insert_post(['post_title' => 'Linked', 'post_status' => 'publish', 'post_content' => 'placeholder']);
    $wpdb->update($wpdb->posts, ['post_content' => $content], ['ID' => $id]);
    update_option('pd_serialized', ['home' => 'https://example.test/project1', 'nested' => ['img' => 'https://example.test/project1/wp-content/uploads/pic.jpg']]);`);
  const remoteBefore = await readSite(sites.project1);
  const remoteLinkedBefore = remoteBefore.linked;
  assert.match(remoteLinkedBefore, /https:\\\/\\\/example\.test\\\/project1\\\/x/, 'test fixture keeps JSON-escaped URLs');
  const remoteConfigHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(sites.project1, 'wp-config.php'))).digest('hex');

  // MySQL 8's default sql_mode, which rejects WordPress's '0000-00-00' column
  // defaults unless the imported dump sets its own mode.
  await remoteDb.executeSql("SET GLOBAL sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';");

  fakeServer = await startFakeCpanel({
    homePath: home,
    username: 'account',
    password: SSH_PASSWORD,
    toolPaths: [path.join(runtimeRoot, 'mariadb', 'bin'), writeFakeUapi(path.join(tempRoot, 'fake-bin'), { port: remoteDb.port, rootPassword: 'remote-root' })]
  });

  // --- Brain Press side.
  const accounts = [buildAccount({ label: 'Main hosting', host: '127.0.0.1', port: fakeServer.port, username: 'account', authType: 'password' })];
  runtime.credentialStore.set(accounts[0].credentialId, SSH_PASSWORD);
  const siteManager = new SiteManager({ runtime });
  sync = new SyncManager({ runtime, siteManager, getAccounts: () => accounts, publishDatabaseHost: `127.0.0.1:${remoteDb.port}` });

  const firstContact = await sync.testAccount(accounts[0].id);
  assert.equal(firstContact.needsTrust, true);
  assert.match(firstContact.fingerprint, /^SHA256:/);
  accounts[0].hostKeyFingerprint = 'SHA256:not-the-real-key';
  await assert.rejects(sync.testAccount(accounts[0].id), /fingerprint changed/);
  accounts[0].hostKeyFingerprint = firstContact.fingerprint;
  assert.equal((await sync.testAccount(accounts[0].id)).ok, true);

  const discovery = await sync.discover(accounts[0].id);
  const byPath = Object.fromEntries(discovery.projects.map((project) => [project.path, project]));
  assert.equal(byPath['public_html'].wordpress, false);
  assert.equal(byPath['public_html/project1'].wordpress, true);
  assert.equal(byPath['public_html/project1'].version, manifest.wordpressVersion);
  assert.equal(byPath['public_html/project10'].wordpress, true);
  assert.equal(byPath['public_html/cgi-bin'].wordpress, false);

  const inspection = await sync.inspect(accounts[0].id, 'public_html/project1');
  assert.equal(inspection.url, 'https://example.test/project1');
  assert.equal(inspection.tablePrefix, 'wp_');
  assert.ok(inspection.warnings.some((warning) => /shared with/.test(warning)), 'shared database is reported');
  assert.equal(JSON.stringify(inspection).includes(REMOTE_DB_PASSWORD), false, 'the database password never leaves the main process');
  assert.equal(inspection.php.web, '8.4', 'the web PHP comes from the cPanel handler in .htaccess');
  assert.equal(inspection.php.handler, 'ea-php84');
  assert.deepEqual(inspection.php.local, { minor: '8.4', matches: true });

  // --- Pull.
  const progress = [];
  const { site: pulled } = await sync.pull({
    accountId: accounts[0].id, remotePath: 'public_html/project1', name: 'Project One', workspacePath,
    onProgress: (event) => progress.push(event.message)
  });
  assert.ok(progress.includes('Pull complete'));
  assert.equal(pulled.remote.path, 'public_html/project1');
  assert.equal(pulled.remote.url, 'https://example.test/project1');
  assert.equal(pulled.phpVersion, '8.4', 'the local copy runs the PHP the server uses');
  assert.equal(pulled.remote.phpVersion, '8.4');
  assert.equal(pulled.remote.wordpressVersion, pulled.wordpressVersion);
  const localUrl = `http://localhost:${pulled.port}`;
  const localConfig = fs.readFileSync(path.join(pulled.folderPath, 'wp-config.php'), 'utf8');
  assert.match(localConfig, new RegExp(`'DB_NAME', '${pulled.database.name}'`));
  assert.match(localConfig, /'FORCE_SSL_ADMIN', false/);
  assert.match(localConfig, /'PD_CUSTOM_CONSTANT', 'keep-me'/, 'custom constants are kept');
  assert.match(localConfig, new RegExp(`'WP_HOME', '${localUrl}'`));
  assert.equal(localConfig.includes('cp_user'), false, 'remote database login is not kept locally');

  const local = await readSite(pulled.folderPath);
  assert.equal(local.siteurl, localUrl);
  assert.ok(local.linked.includes(`${localUrl}/about/`), local.linked);
  assert.ok(local.linked.includes('https://example.test/project10/'), 'a sibling site with a longer name is untouched');
  assert.ok(local.linked.includes(`http:\\/\\/localhost:${pulled.port}\\/x`), 'JSON-escaped URLs are rewritten');
  assert.equal(local.serialized.home, localUrl, 'serialized options are rewritten safely');
  assert.equal(local.serialized.nested.img, `${localUrl}/wp-content/uploads/pic.jpg`);

  await siteManager.start(pulled);
  const home200 = await get(`${localUrl}/`);
  assert.equal(home200.statusCode, 200);
  assert.ok(home200.body.includes(`localhost:${pulled.port}`));
  assert.equal((await get(`${localUrl}/wp-admin/`)).statusCode, 302);

  // --- Local changes: a theme file, a setting, and new content.
  const themeDir = fs.readdirSync(path.join(pulled.folderPath, 'wp-content', 'themes'))
    .find((entry) => fs.statSync(path.join(pulled.folderPath, 'wp-content', 'themes', entry)).isDirectory());
  fs.writeFileSync(path.join(pulled.folderPath, 'wp-content', 'themes', themeDir, 'brainpress-push.txt'), 'made locally');
  // Login as admin leaves its local-only plugin and token in mu-plugins.
  createLoginToken(pulled.folderPath, 1);
  fs.writeFileSync(path.join(pulled.folderPath, 'wp-content', 'mu-plugins', 'site-helper.php'), '<?php // pushed with plugins');
  await evalPhp(pulled.folderPath, `
    update_option('blogname', 'Changed Locally');
    wp_insert_post(['post_title' => 'Made locally', 'post_status' => 'publish', 'post_content' => '<a href="${localUrl}/new-page/">New</a>']);`);

  let preview = await sync.pushPreview(pulled);
  assert.deepEqual(preview.drift, []);
  assert.equal(preview.confirmationText, 'project1');

  // Someone comments on the live site after the pull.
  await evalPhp(sites.project1, "wp_insert_comment(['comment_post_ID' => 1, 'comment_content' => 'Live comment', 'comment_approved' => 1]);");
  preview = await sync.pushPreview(pulled);
  assert.ok(preview.drift.some((line) => /Comments changed/.test(line)));

  await assert.rejects(sync.push(pulled, { scopes: { database: true }, confirmation: 'wrong' }), /Type project1/);
  await assert.rejects(sync.push(pulled, { scopes: { database: true }, confirmation: 'project1' }), /live database changed/);
  const pushed = await sync.push(pulled, {
    scopes: { database: true, themes: true, plugins: true }, confirmation: 'project1', acknowledgeDrift: true
  });
  assert.match(pushed.backup, /^\d{8}-\d{6}$/);

  const remoteAfter = await readSite(sites.project1);
  assert.equal(remoteAfter.blogname, 'Changed Locally');
  assert.equal(remoteAfter.siteurl, 'https://example.test/project1');
  assert.ok(remoteAfter.linked.includes('https://example.test/project1/about/'));
  assert.ok(remoteAfter.linked.includes('https://example.test/project10/'));
  assert.ok(remoteAfter.fresh.includes('https://example.test/project1/new-page/'), remoteAfter.fresh);
  assert.equal(remoteAfter.serialized.home, 'https://example.test/project1');
  assert.deepEqual(remoteAfter.tables.sort(), remoteBefore.tables.sort(), 'every site table is pushed, not only ones containing URLs');
  assert.equal(remoteAfter.users, remoteBefore.users);
  assert.equal(remoteAfter.terms, remoteBefore.terms);
  assert.equal((await readSite(sites.project10)).blogname, 'Remote Ten', 'the other site in the shared database is untouched');
  assert.ok(fs.existsSync(path.join(sites.project1, 'wp-content', 'themes', themeDir, 'brainpress-push.txt')));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(sites.project1, 'wp-config.php'))).digest('hex'), remoteConfigHash, 'remote wp-config.php is never overwritten');
  assert.match(fs.readFileSync(path.join(sites.project1, '.htaccess'), 'utf8'), /ea-php84/, 'remote .htaccess is never overwritten');
  assert.ok(fs.existsSync(path.join(sites.project1, 'wp-content', 'mu-plugins', 'site-helper.php')), 'mu-plugins are pushed with plugins');
  for (const file of ['brainpress-login.php', '.brainpress-login.json']) {
    assert.equal(fs.existsSync(path.join(sites.project1, 'wp-content', 'mu-plugins', file)), false, `${file} stays on this computer`);
  }
  const backupDir = path.join(home, '.brainpress', 'backups', 'public_html_project1', pushed.backup);
  for (const file of ['db.sql.gz', 'files.tar.gz', 'manifest.txt']) assert.ok(fs.existsSync(path.join(backupDir, file)), `${file} backup exists`);
  assert.equal(fs.readdirSync(path.join(home, '.brainpress', 'tmp')).filter((name) => !name.startsWith('status.')).length, 0, 'uploads are cleaned up');
  assert.ok(pushed.site.remote.history[0].localBackup, 'a local copy of the server backup is kept');
  assert.deepEqual((await sync.pushPreview(pushed.site)).drift, [], 'the baseline moves forward after a push');

  // --- Restore the pre-push server state.
  const firstRestore = await sync.restore(pushed.site, pushed.backup, { confirmation: 'project1' });
  const restored = await readSite(sites.project1);
  assert.equal(restored.blogname, 'Remote One');
  assert.equal(restored.comments, remoteAfter.comments + 1, 'the live comment is back');

  // --- Backups taken by PressDock live in ~/.pressdock and carry no backupRoot.
  const projectBackups = (root) => path.join(home, root, 'backups', 'public_html_project1');
  fs.mkdirSync(projectBackups('.pressdock'), { recursive: true });
  fs.renameSync(path.join(projectBackups('.brainpress'), firstRestore.backup), path.join(projectBackups('.pressdock'), firstRestore.backup));
  const legacySite = siteManager.updateConfig(firstRestore.site, (config) => { delete config.remote.history[0].backupRoot; });
  await new Promise((resolve) => setTimeout(resolve, 1100)); // backup ids have one-second resolution
  await sync.restore(legacySite, firstRestore.backup, { confirmation: 'project1' });
  assert.equal((await readSite(sites.project1)).blogname, 'Changed Locally', 'a PressDock backup is restored from ~/.pressdock');
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await sync.restore(siteManager.readSite(pulled.folderPath), pushed.backup, { confirmation: 'project1' });
  assert.equal((await readSite(sites.project1)).blogname, 'Remote One');

  // --- Refresh the local copy from the server.
  const refreshed = (await sync.refresh(siteManager.readSite(pulled.folderPath), { includeFiles: false })).site;
  const localAfterRefresh = await readSite(refreshed.folderPath);
  assert.equal(localAfterRefresh.blogname, 'Remote One');
  assert.equal(localAfterRefresh.siteurl, localUrl);
  assert.equal(refreshed.remote.history[0].type, 'refresh');

  // --- Publish a site made on this computer to a new folder.
  const installLocal = async (site, title) => remoteCli.run(site.folderPath, ['core', 'install', `--url=http://localhost:${site.port}`, `--title=${title}`,
    '--admin_user=admin', '--admin_password=admin-pass-123', '--admin_email=admin@example.test', '--skip-email']);
  const fresh = await siteManager.create({ workspacePath, name: 'Fresh Site' });
  await installLocal(fresh, 'Made Here');
  fs.mkdirSync(path.join(home, 'public_html', 'taken'));
  fs.writeFileSync(path.join(home, 'public_html', 'taken', 'index.html'), 'someone else');
  await assert.rejects(sync.publish(fresh, { accountId: accounts[0].id, path: 'public_html/taken', url: 'https://example.test/taken', confirmation: 'taken' }), /already has files/);
  assert.equal(fs.readFileSync(path.join(home, 'public_html', 'taken', 'index.html'), 'utf8'), 'someone else');
  await assert.rejects(sync.publish(fresh, { accountId: accounts[0].id, path: 'public_html/project1', url: 'https://example.test/project1', confirmation: 'project1' }), /already has files/, 'an existing site is never published over');
  await assert.rejects(sync.publish(fresh, { accountId: accounts[0].id, path: 'mail/fresh', url: 'https://example.test/fresh', confirmation: 'fresh' }), /outside the folders/);

  const targets = await sync.publishTargets(accounts[0].id, 'public_html/fresh-site');
  assert.equal(targets.folderState, 'missing');
  assert.equal(targets.suggestedUrl, 'https://example.test/fresh-site');
  assert.equal(targets.canCreateDatabase, true);
  const published = await sync.publish(fresh, { accountId: accounts[0].id, path: 'public_html/fresh-site', url: targets.suggestedUrl, confirmation: 'fresh-site' });
  assert.match(published.database, /^account_freshsite_[a-z0-9]{4}$/);
  assert.equal(published.site.remote.path, 'public_html/fresh-site');
  assert.equal(published.site.remote.history[0].type, 'publish');
  const freshRemote = path.join(home, 'public_html', 'fresh-site');
  const freshConfig = parseWpConfig(fs.readFileSync(path.join(freshRemote, 'wp-config.php'), 'utf8'));
  assert.equal(freshConfig.database, published.database);
  assert.match(fs.readFileSync(path.join(freshRemote, '.htaccess'), 'utf8'), /RewriteBase \/fresh-site\//);
  for (const file of ['brainpress.json', '.brainpress-router.php']) assert.equal(fs.existsSync(path.join(freshRemote, file)), false, `${file} stays on this computer`);
  const freshLive = await readSite(freshRemote);
  assert.equal(freshLive.siteurl, 'https://example.test/fresh-site');
  assert.equal(freshLive.blogname, 'Made Here');
  assert.equal((await readSite(sites.project1)).blogname, 'Remote One', 'other sites are untouched');
  await assert.rejects(sync.publish(published.site, { accountId: accounts[0].id, path: 'public_html/again', url: 'https://example.test/again', confirmation: 'again' }), /already linked/);

  // A database that already has the prefix's tables is refused before anything is written.
  const other = await siteManager.create({ workspacePath, name: 'Other Site' });
  await installLocal(other, 'Other');
  await assert.rejects(sync.publish(other, {
    accountId: accounts[0].id, path: 'public_html/other', url: 'https://example.test/other', confirmation: 'other',
    database: { mode: 'existing', name: freshConfig.database, user: freshConfig.user, password: freshConfig.password }
  }), /already has tables starting with wp_/);
  assert.equal(fs.existsSync(path.join(home, 'public_html', 'other')), false, 'nothing was created for the refused publish');

  // After publishing, the site pushes like a pulled one.
  await evalPhp(published.site.folderPath, "update_option('blogname', 'Made Here v2');");
  await sync.push(published.site, { scopes: { database: true, themes: true }, confirmation: 'fresh-site' });
  assert.equal((await readSite(freshRemote)).blogname, 'Made Here v2');

  // --- Delete the local site.
  await siteManager.delete(refreshed, { removeFolder: (folder) => fs.promises.rm(folder, { recursive: true, force: true }) });
  assert.equal(fs.existsSync(refreshed.folderPath), false);
  const databases = await runtime.database.executeSql('SHOW DATABASES;');
  assert.equal(databases.includes(refreshed.database.name), false);
});
