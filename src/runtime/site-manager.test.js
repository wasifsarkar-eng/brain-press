const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { SiteManager, createWpConfig, hasGitRemote, localSiteUrl, makeSiteConfig, siteSlug, updateGitIgnore } = require('./site-manager');

test('site URLs opened in the browser are always rebuilt from the local port', () => {
  assert.equal(localSiteUrl({ port: 8010, domain: 'file:///C:/Windows/System32/calc.exe' }), 'http://localhost:8010');
  assert.throws(() => localSiteUrl({ port: '8010' }), /port is invalid/);
  assert.throws(() => localSiteUrl({ port: 80 }), /port is invalid/);
});

test('a site counts as Git-connected only when a remote is configured', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-git-remote-'));
  context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, '.git'));
  fs.writeFileSync(path.join(folder, '.git', 'config'), '[core]\n\tbare = false\n');
  assert.equal(hasGitRemote(folder), false);
  fs.appendFileSync(path.join(folder, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/owner/repo.git\n');
  assert.equal(hasGitRemote(folder), true);
});

test('site names become safe portable folder slugs', () => {
  assert.equal(siteSlug('Studio North'), 'studio-north');
  assert.equal(siteSlug(' Café & Co '), 'cafe-co');
  assert.throws(() => siteSlug('...'), /letters or numbers/);
});

test('WordPress configuration receives isolated database credentials and local URL', () => {
  const site = makeSiteConfig({
    id: 'site-id', name: 'Studio', slug: 'studio', wordpressVersion: '6.9.2',
    database: { name: 'brainpress_studio_12345678', user: 'brainpress_studio_12345678', password: "pass'word", host: '127.0.0.1', port: 3306 },
    port: 8010, createdAt: '2026-01-01T00:00:00.000Z'
  });
  const config = createWpConfig({
    database: { name: 'brainpress_studio_12345678', user: 'brainpress_studio_12345678', password: "pass'word", host: '127.0.0.1', port: 3306 },
    domain: site.domain,
    tablePrefix: site.database.tablePrefix,
    salts: Array(8).fill('random-salt')
  });

  assert.equal(site.domain, 'http://localhost:8010');
  assert.match(config, /DB_PASSWORD', 'pass\\'word'/);
  assert.match(config, /DB_HOST', '127\.0\.0\.1:3306'/);
  assert.match(config, /WP_SITEURL/);
});

test('WordPress config accepts the database manager credential shape', () => {
  const credentials = {
    database: 'brainpress_studio_12345678',
    user: 'brainpress_studio_12345678',
    password: 'random-secret',
    host: '127.0.0.1',
    port: 3306
  };
  const site = makeSiteConfig({
    id: 'site-id', name: 'Studio', slug: 'studio', wordpressVersion: '7.1.2',
    database: credentials, port: 8010, createdAt: '2026-01-01T00:00:00.000Z'
  });
  const config = createWpConfig({
    database: credentials,
    domain: site.domain,
    tablePrefix: site.database.tablePrefix,
    salts: Array(8).fill('random-salt')
  });

  assert.equal(site.database.name, credentials.database);
  assert.match(config, /DB_NAME', 'brainpress_studio_12345678'/);
});
test('a site saved by PressDock is renamed to brainpress.json when it is first read', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-legacy-site-'));
  context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const config = makeSiteConfig({
    id: 'legacy-id', name: 'Old', slug: 'old', wordpressVersion: '7.1.2',
    database: { name: 'pressdock_old_12345678', user: 'pressdock_old_12345678', host: '127.0.0.1', port: 3306 },
    port: 8011, createdAt: '2026-01-01T00:00:00.000Z'
  });
  fs.writeFileSync(path.join(folder, 'pressdock.json'), JSON.stringify(config));
  const site = new SiteManager({ runtime: {} }).readSite(folder);
  assert.equal(site.id, 'legacy-id');
  assert.equal(site.database.name, 'pressdock_old_12345678', 'existing databases keep their names');
  assert.ok(fs.existsSync(path.join(folder, 'brainpress.json')));
  assert.equal(fs.existsSync(path.join(folder, 'pressdock.json')), false);
});

test('an older .gitignore learns the local-only files once', (context) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'brainpress-ignore-'));
  context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const ignore = path.join(folder, '.gitignore');
  fs.writeFileSync(ignore, 'wp-config.php\n.pressdock-router.php');
  assert.equal(updateGitIgnore(ignore), true);
  assert.equal(updateGitIgnore(ignore), false);
  assert.equal(fs.readFileSync(ignore, 'utf8'), 'wp-config.php\n.pressdock-router.php\n.brainpress-router.php\nwp-content/mu-plugins/brainpress-login.php\nwp-content/mu-plugins/.brainpress-login.json\n');
});
