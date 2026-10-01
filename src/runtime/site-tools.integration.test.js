const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { RuntimeManager } = require('./runtime-manager');
const { SiteManager } = require('./site-manager');
const { SiteTools, createLoginToken, readWordPressVersion } = require('./site-tools');
const { createTestSafeStorage, requestOnce } = require('../../test-support/local-wordpress');

// These tests use the staged runtime (build/runtime), which carries every
// bundled PHP version, never an older packaged build.
const projectRoot = path.resolve(__dirname, '../..');
const runtimeRoot = path.join(projectRoot, 'build', 'runtime');
const phpVersions = ['php', 'php-8.1', 'php-8.2', 'php-8.3'];
const runtimeAvailable = phpVersions.every((folder) => fs.existsSync(path.join(runtimeRoot, folder, 'php.exe')))
  && fs.existsSync(path.join(runtimeRoot, 'mariadb', 'bin', 'mariadbd.exe'))
  && fs.existsSync(path.join(runtimeRoot, 'wp-cli', 'wp-cli.phar'));
const networkTestsEnabled = process.env.BRAINPRESS_NETWORK_TESTS === '1';

async function setUp(context, name) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press site tools '));
  const workspacePath = path.join(tempRoot, 'workspace');
  fs.mkdirSync(workspacePath);
  const runtime = new RuntimeManager({ userDataPath: path.join(tempRoot, 'data'), resourcesPath: projectRoot, isPackaged: false, safeStorage: createTestSafeStorage() });
  const siteManager = new SiteManager({ runtime });
  const tools = new SiteTools({ runtime, siteManager });
  context.after(async () => {
    await runtime.stopAll().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await runtime.initialize();
  let site = await siteManager.create({ workspacePath, name });
  await tools.wp(site, ['core', 'install', `--url=${site.domain}`, '--title=Tools test', '--admin_user=admin', '--admin_password=local-only-1', '--admin_email=admin@example.invalid', '--skip-email']);
  site = siteManager.readSite(site.folderPath);
  return { runtime, siteManager, tools, site };
}

const cookieHeader = (response) => (response.headers['set-cookie'] || []).map((cookie) => cookie.split(';')[0]).join('; ');

test('Login as admin opens wp-admin once with a short-lived token', { skip: !runtimeAvailable && 'Stage the Windows runtimes first.', timeout: 240000 }, async (context) => {
  const { siteManager, tools, site } = await setUp(context, 'Login Test');
  await tools.wp(site, ['user', 'create', 'second', 'second@example.invalid', '--role=administrator', '--user_pass=local-only-2']);
  await tools.wp(site, ['user', 'create', 'writer', 'writer@example.invalid', '--role=editor', '--user_pass=local-only-3']);
  const admins = await tools.listAdmins(site);
  assert.deepEqual(admins.map((admin) => admin.login).sort(), ['admin', 'second'], 'only administrators are offered');

  await siteManager.start(site);
  const second = admins.find((admin) => admin.login === 'second');
  const { url } = await tools.adminLoginUrl(site, second.id);
  assert.match(url, new RegExp(`^http://localhost:${site.port}/\\?brainpress_login=[a-f0-9]{64}$`));
  const login = await requestOnce(url);
  assert.equal(login.statusCode, 302, login.body.slice(0, 300));
  assert.match(login.headers.location, /\/wp-admin\/$/);
  assert.match(cookieHeader(login), /wordpress_logged_in_/);
  const dashboard = await requestOnce(`http://localhost:${site.port}/wp-admin/`, { headers: { Cookie: cookieHeader(login) } });
  assert.equal(dashboard.statusCode, 200, 'the cookie opens the dashboard');
  assert.match(dashboard.body, /second/);

  const reused = await requestOnce(url);
  assert.equal(reused.statusCode, 403, 'a token works only once');
  assert.equal(cookieHeader(reused).includes('wordpress_logged_in_'), false);

  const expired = createLoginToken(site.folderPath, second.id, { now: Date.now() - 5 * 60 * 1000 });
  assert.equal((await requestOnce(`http://localhost:${site.port}/?brainpress_login=${expired}`)).statusCode, 403, 'an expired token is refused');

  const editor = (await tools.wpJson(site, ['user', 'get', 'writer', '--fields=ID', '--format=json'])).ID;
  await assert.rejects(tools.adminLoginUrl(site, Number(editor)), /not an administrator/);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'wp-content', 'mu-plugins', '.brainpress-login.json')), false, 'no token is left behind');
});

test('a plugin that crashes the site can be switched off from Brain Press', { skip: !runtimeAvailable && 'Stage the Windows runtimes first.', timeout: 240000 }, async (context) => {
  const { siteManager, tools, site } = await setUp(context, 'Plugin Test');
  const pluginDir = (name) => path.join(site.folderPath, 'wp-content', 'plugins', name);
  for (const name of ['careful', 'crashy']) {
    fs.mkdirSync(pluginDir(name), { recursive: true });
    fs.writeFileSync(path.join(pluginDir(name), `${name}.php`), `<?php\n/**\n * Plugin Name: ${name} plugin\n * Version: 1.0\n */\n`);
  }
  let plugins = await tools.setPluginActive(site, 'crashy', true);
  plugins = await tools.setPluginActive(site, 'careful', true);
  assert.deepEqual(plugins.filter((plugin) => plugin.status === 'active').map((plugin) => plugin.name).sort(), ['careful', 'crashy']);

  // Now the plugin fatals on every request.
  fs.appendFileSync(path.join(pluginDir('crashy'), 'crashy.php'), "throw new RuntimeException('crashy broke the site');\n");
  await siteManager.start(site);
  assert.equal((await requestOnce(`http://localhost:${site.port}/`)).statusCode, 500, 'the site is broken');
  const listed = await tools.listPlugins(site);
  assert.equal(listed.find((plugin) => plugin.name === 'crashy').status, 'active', 'listing still works');
  plugins = await tools.setPluginActive(site, 'crashy', false);
  assert.equal(plugins.find((plugin) => plugin.name === 'crashy').status, 'inactive');
  assert.equal((await requestOnce(`http://localhost:${site.port}/`)).statusCode, 200, 'the site works again');

  plugins = await tools.deactivateAllPlugins(site);
  assert.equal(plugins.some((plugin) => plugin.status === 'active'), false);
  await assert.rejects(tools.setPluginActive(site, '../../wp-config', false), /not valid/);
});

test('each site runs on its chosen PHP version with its own php.ini', { skip: !runtimeAvailable && 'Stage the Windows runtimes first.', timeout: 240000 }, async (context) => {
  const { runtime, siteManager, site } = await setUp(context, 'PHP Test');
  assert.deepEqual(runtime.listPhpRuntimes().map((entry) => entry.minor), ['8.4', '8.3', '8.2', '8.1']);
  assert.equal(site.phpVersion, '8.4');
  fs.writeFileSync(path.join(site.folderPath, 'php-probe.php'), "<?php echo PHP_VERSION . '|' . ini_get('memory_limit') . '|' . (extension_loaded('mysqli') ? 'mysqli' : 'no-mysqli');");
  const probe = async () => (await requestOnce(`http://localhost:${site.port}/php-probe.php`)).body;

  await siteManager.start(site);
  assert.match(await probe(), /^8\.4\.\d+\|256M\|mysqli$/);

  const iniPath = runtime.sitePhpIniPath(site.id);
  fs.appendFileSync(iniPath, 'memory_limit=384M\r\n');
  let updated = await siteManager.setPhpVersion(site, '8.1');
  assert.equal(updated.phpVersion, '8.1');
  assert.equal(updated.running, true, 'a running site restarts on the new version');
  assert.match(await probe(), /^8\.1\.\d+\|384M\|mysqli$/, 'user php.ini lines survive the switch');
  assert.match(fs.readFileSync(iniPath, 'utf8'), /php-8\.1/);
  assert.equal((await requestOnce(`http://localhost:${site.port}/wp-login.php`)).statusCode, 200, 'WordPress runs on PHP 8.1');

  updated = await siteManager.setPhpVersion(updated, '8.3');
  assert.match(await probe(), /^8\.3\.\d+\|384M\|mysqli$/);
  await assert.rejects(siteManager.setPhpVersion(updated, '7.4'), /not bundled/);
});

test('the WordPress version of a site can be changed and verified', { skip: (!runtimeAvailable || !networkTestsEnabled) && 'Needs the staged runtimes and BRAINPRESS_NETWORK_TESTS=1 (downloads from WordPress.org).', timeout: 600000 }, async (context) => {
  const { runtime, siteManager, tools, site } = await setUp(context, 'Core Test');
  const releases = await tools.listWordPressVersions();
  const target = releases.find((release) => release.version !== site.wordpressVersion && !release.insecure);
  const backupPath = path.join(runtime.paths.backups, site.id, 'before-core.sql.gz');
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  await siteManager.start(site);
  const updated = await tools.setWordPressVersion(site, target.version, { backupPath });
  assert.equal(updated.wordpressVersion, target.version);
  assert.equal(readWordPressVersion(site.folderPath), target.version);
  assert.ok(fs.statSync(backupPath).size > 1000, 'the database was backed up first');
  assert.equal(runtime.php.getSiteStatus(site.id).running, true, 'the site is running again');
  assert.equal((await requestOnce(`http://localhost:${site.port}/wp-login.php`)).statusCode, 200);
});
