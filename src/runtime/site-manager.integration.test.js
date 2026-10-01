const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { RuntimeManager } = require('./runtime-manager');
const { SiteManager } = require('./site-manager');

const projectRoot = path.resolve(__dirname, '../..');
const packagedResourcesPath = path.join(projectRoot, 'release', 'win-unpacked', 'resources');
const packagedRuntimePath = path.join(packagedResourcesPath, 'runtime');
const stagedRuntimePath = path.join(projectRoot, 'build', 'runtime');

function isCompleteRuntime(root) {
  return fs.existsSync(path.join(root, 'php', 'php.exe'))
    && fs.existsSync(path.join(root, 'mariadb', 'bin', 'mariadbd.exe'))
    && fs.existsSync(path.join(root, 'git', 'cmd', 'git.exe'))
    && fs.existsSync(path.join(root, 'wordpress'))
    && fs.existsSync(path.join(root, 'runtime-manifest.json'));
}

// Prefer a complete packaged runtime, but never let a partial or interrupted
// package build hide the staged runtime and silently skip this test.
const usePackagedRuntime = isCompleteRuntime(packagedRuntimePath);
const runtimeRoot = usePackagedRuntime ? packagedRuntimePath : stagedRuntimePath;
const runtimeResourcesPath = usePackagedRuntime ? packagedResourcesPath : projectRoot;
const runtimeAvailable = isCompleteRuntime(runtimeRoot);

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
      const iv = value.subarray(0, 12);
      const tag = value.subarray(12, 28);
      const encrypted = value.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    }
  };
}

function requestOnce(url, { method = 'GET', form } = {}) {
  const body = form ? new URLSearchParams(form).toString() : null;
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method,
      timeout: 60000,
      headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}
    }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body: text }));
    });
    request.once('error', reject);
    request.once('timeout', () => { request.destroy(); reject(new Error('Local site request timed out.')); });
    if (body) request.write(body);
    request.end();
  });
}

async function installWordPress(siteUrl) {
  const password = crypto.randomBytes(12).toString('hex');
  const result = await requestOnce(`${siteUrl}/wp-admin/install.php?step=2`, {
    method: 'POST',
    form: {
      weblog_title: 'Brain Press test', user_name: 'admin', admin_password: password, admin_password2: password,
      pw_weak: '1', admin_email: 'admin@example.invalid', blog_public: '0', language: ''
    }
  });
  assert.equal(result.statusCode, 200);
  assert.match(result.body, /Success!|has been installed/i);
}

function get(url, redirects = 0) {
  if (redirects > 5) return Promise.reject(new Error('Local WordPress redirected too many times.'));
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: 15000 }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        const next = new URL(response.headers.location, url);
        const current = new URL(url);
        if (next.hostname !== 'localhost' || next.port !== current.port) {
          response.resume();
          resolve({ statusCode: response.statusCode, headers: response.headers, body: '' });
          return;
        }
        response.resume();
        resolve(get(next.toString(), redirects + 1));
        return;
      }
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body }));
    });
    request.once('error', reject);
    request.once('timeout', () => { request.destroy(); reject(new Error('Local site request timed out.')); });
  });
}

test('standalone site create/start/stop/restart runs real WordPress without Docker', {
  skip: !runtimeAvailable && 'Verified Windows PHP, MariaDB, and WordPress runtimes must be staged.',
  timeout: 180000
}, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press standalone site '));
  const workspacePath = path.join(tempRoot, 'workspace on another drive simulation');
  const userDataPath = path.join(tempRoot, 'private app data');
  fs.mkdirSync(workspacePath, { recursive: true });
  const runtime = new RuntimeManager({
    userDataPath,
    resourcesPath: runtimeResourcesPath,
    isPackaged: usePackagedRuntime,
    safeStorage: createTestSafeStorage()
  });
  const manager = new SiteManager({ runtime });
  context.after(async () => {
    await runtime.stopAll().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  await runtime.initialize();
  const site = await manager.create({ workspacePath, name: 'Studio North', wordpressVersion: 'latest' });
  assert.equal(site.wordpressVersion, JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'runtime-manifest.json'), 'utf8')).wordpressVersion);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'wp-admin', 'index.php')), true);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'wp-includes', 'version.php')), true);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'wp-config.php')), true);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'brainpress.json')), true);
  // Git is an optional add-on, enabled per site.
  assert.equal(fs.existsSync(path.join(site.folderPath, '.git')), false);
  await manager.enableGit(site);
  assert.equal(fs.existsSync(path.join(site.folderPath, '.git')), true);
  assert.match(fs.readFileSync(path.join(site.folderPath, '.gitignore'), 'utf8'), /^wp-config\.php$/m);
  assert.equal(fs.existsSync(path.join(site.folderPath, 'compose.yaml')), false);
  assert.equal(fs.existsSync(path.join(userDataPath, 'BrainPress', 'data', 'mariadb')), true);

  const started = await manager.start(site);
  assert.equal(started.running, true);
  const health = await get(`http://127.0.0.1:${site.port}/__brainpress_health?token=${encodeURIComponent(manager.running.get(site.id).token)}`);
  assert.equal(health.statusCode, 200);
  assert.match(health.body, /Brain Press local runtime/);
  const config = JSON.parse(fs.readFileSync(path.join(site.folderPath, 'brainpress.json'), 'utf8'));
  const password = runtime.credentialStore.get(config.database.credentialId);
  const phpQuote = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const probePath = path.join(site.folderPath, 'db-probe.php');
  fs.writeFileSync(probePath, `<?php $db = new mysqli('127.0.0.1', ${phpQuote(config.database.user)}, ${phpQuote(password)}, ${phpQuote(config.database.name)}, ${config.database.port}); echo $db->connect_errno . ':' . $db->connect_error;`);
  const databaseProbe = await get(`http://127.0.0.1:${site.port}/db-probe.php`);
  fs.rmSync(probePath, { force: true });
  const probeLog = fs.readFileSync(path.join(runtime.paths.logs, `site-${site.id}.log`), 'utf8');
  assert.equal(databaseProbe.body, '0:', `DB probe returned HTTP ${databaseProbe.statusCode}; body: ${databaseProbe.body}; metadata: ${JSON.stringify(config.database)}; PHP log: ${probeLog}`);
  assert.equal((await get(`http://127.0.0.1:${site.port}/wp-config.php`)).statusCode, 404);
  assert.equal((await get(`http://127.0.0.1:${site.port}/brainpress.json`)).statusCode, 404);
  assert.equal((await get(`http://127.0.0.1:${site.port}/.git/config`)).statusCode, 404);
  const wordpress = await get(`${site.domain}/wp-login.php`);
  const phpLog = fs.readFileSync(path.join(runtime.paths.logs, `site-${site.id}.log`), 'utf8');
  assert.equal(wordpress.statusCode, 200, `WordPress response: ${wordpress.body}\nPHP log: ${phpLog}`);
  assert.match(wordpress.body, /WordPress &rsaquo; Installation|Select a default language/i);

  // Directory URLs must reach their own index.php, not the front-end router.
  await installWordPress(site.domain);
  const dashboard = await requestOnce(`${site.domain}/wp-admin/`);
  assert.equal(dashboard.statusCode, 302, `Expected /wp-admin/ to require login; got HTTP ${dashboard.statusCode}`);
  assert.match(dashboard.headers.location, /\/wp-login\.php\?redirect_to=/);

  // Concurrent starts of a running site must not spawn a second server.
  const runningPid = runtime.php.getSiteStatus(site.id).pid;
  await Promise.all([manager.start(site), manager.start(site)]);
  assert.equal(runtime.php.getSiteStatus(site.id).pid, runningPid);

  const secondSite = await manager.create({ workspacePath, name: 'Studio East', wordpressVersion: 'latest' });
  assert.notEqual(secondSite.port, site.port);
  assert.notEqual(secondSite.database.name, site.database.name);
  await manager.start(secondSite);
  assert.equal(manager.runtime.php.getSiteStatus(site.id).running, true);
  assert.equal(manager.runtime.php.getSiteStatus(secondSite.id).running, true);

  const stopped = await manager.stop(site);
  assert.equal(stopped.running, false);
  assert.equal(manager.runtime.php.getSiteStatus(secondSite.id).running, true);

  // A stopped site keeps its port reserved for new sites.
  const thirdSite = await manager.create({ workspacePath, name: 'Studio West', wordpressVersion: 'latest' });
  assert.equal(new Set([site.port, secondSite.port, thirdSite.port]).size, 3);

  assert.equal((await manager.restart(site)).running, true);
  await manager.stop(site);
  await manager.stop(secondSite);
});

test('a new session reclaims database and PHP servers orphaned by a crashed session', {
  skip: !runtimeAvailable && 'Verified Windows PHP, MariaDB, and WordPress runtimes must be staged.',
  timeout: 180000
}, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press crash recovery '));
  const workspacePath = path.join(tempRoot, 'workspace');
  const userDataPath = path.join(tempRoot, 'app data');
  fs.mkdirSync(workspacePath, { recursive: true });
  const safeStorage = createTestSafeStorage();
  const options = { userDataPath, resourcesPath: runtimeResourcesPath, isPackaged: usePackagedRuntime, safeStorage };

  const crashed = new RuntimeManager(options);
  const crashedSites = new SiteManager({ runtime: crashed });
  const recovered = new RuntimeManager(options);
  const recoveredSites = new SiteManager({ runtime: recovered });
  context.after(async () => {
    await recovered.stopAll().catch(() => {});
    await crashed.stopAll().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  await crashed.initialize();
  const site = await crashedSites.create({ workspacePath, name: 'Crash Test' });
  await crashedSites.start(site);
  const orphanedPhp = crashed.php.getSiteStatus(site.id).pid;

  // The second runtime never saw these processes, like Brain Press after a crash.
  await recovered.initialize();
  const started = await recoveredSites.start(site);
  assert.equal(started.running, true);
  assert.notEqual(recovered.php.getSiteStatus(site.id).pid, orphanedPhp);
  assert.equal((await recovered.database.getStatus()).running, true);
  assert.equal((await get(`${site.domain}/wp-login.php`)).statusCode, 200);
  await recoveredSites.stop(site);
});