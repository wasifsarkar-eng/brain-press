const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { WordPressManager } = require('./wordpress-manager');

const manifestPath = path.resolve(__dirname, '../../build/runtime/runtime-manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const networkTestsEnabled = process.env.BRAINPRESS_NETWORK_TESTS === '1';

test('WordPress core downloads, safely extracts, verifies, and reuses a pinned version', {
  skip: (!networkTestsEnabled && 'Downloads from WordPress.org; run `npm run test:network` to include it.')
    || (!manifest?.wordpressVersion && 'Prepare verified Windows runtime metadata before running this integration test.'),
  timeout: 300000
}, async (context) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press WordPress package '));
  context.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const manager = new WordPressManager({
    cachePath: path.join(tempRoot, 'cache'),
    tempPath: path.join(tempRoot, 'temp'),
    defaultVersion: manifest.wordpressVersion,
    logger: { info: (event, details) => console.log(event, details) }
  });

  const downloaded = await manager.ensureVersion(manifest.wordpressVersion);
  assert.equal(downloaded.cached, false);
  assert.equal(fs.existsSync(path.join(downloaded.packagePath, 'wp-admin', 'index.php')), true);
  assert.equal(fs.existsSync(path.join(downloaded.packagePath, 'license.txt')), true);
  const marker = JSON.parse(fs.readFileSync(path.join(downloaded.packagePath, '.brainpress-verified.json'), 'utf8'));
  assert.equal(marker.version, manifest.wordpressVersion);
  assert.ok(marker.fileCount >= 100);

  const reused = await manager.ensureVersion(manifest.wordpressVersion);
  assert.equal(reused.cached, true);
  assert.equal(reused.packagePath, downloaded.packagePath);
});