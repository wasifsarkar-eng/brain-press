const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { extractZip } = require('./safe-zip');

// Packages verified before the rename to Brain Press carry the PressDock marker.
const VERIFIED_MARKERS = ['.brainpress-verified.json', '.pressdock-verified.json'];

function get(url, redirects = 0) {
  if (redirects > 5) return Promise.reject(new Error('Too many redirects from the WordPress download service.'));
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'BrainPress-WordPress-manager' } }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        resolve(get(new URL(response.headers.location, url).toString(), redirects + 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`WordPress service returned HTTP ${response.statusCode}.`));
        return;
      }
      resolve(response);
    }).once('error', reject);
  });
}

async function download(url, destination) {
  const response = await get(url);
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destination, { flags: 'wx' });
    response.pipe(output);
    output.once('finish', () => output.close(resolve));
    output.once('error', (error) => {
      response.destroy();
      output.close(() => fs.rm(destination, { force: true }, () => reject(error)));
    });
  });
}

async function fetchJson(url) {
  const response = await get(url);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function md5(filePath) {
  const digest = crypto.createHash('md5');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => digest.update(chunk));
    stream.once('error', reject);
    stream.once('end', resolve);
  });
  return digest.digest('hex');
}

function assertVersion(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error('The WordPress version returned by WordPress.org was invalid.');
  }
  return version;
}

class WordPressManager {
  constructor({ cachePath, bundledCachePath, defaultVersion, tempPath, logger }) {
    this.cachePath = path.resolve(cachePath);
    this.bundledCachePath = bundledCachePath ? path.resolve(bundledCachePath) : null;
    this.defaultVersion = defaultVersion || null;
    this.tempPath = path.resolve(tempPath);
    this.logger = logger;
  }

  async getLatestVersion() {
    const data = await fetchJson('https://api.wordpress.org/core/version-check/1.7/?locale=en_US');
    const offer = data.offers?.find((entry) => entry.response === 'latest') || data.offers?.[0];
    if (!offer?.version) throw new Error('WordPress.org did not return a stable WordPress version.');
    return assertVersion(offer.version);
  }

  async verifyPackage(packageRoot, version) {
    const checksums = await fetchJson(`https://api.wordpress.org/core/checksums/1.0/?version=${encodeURIComponent(version)}&locale=en_US`);
    if (checksums.error || !checksums.checksums || Object.keys(checksums.checksums).length < 100) {
      throw new Error(`WordPress.org did not return a complete checksum list for ${version}.`);
    }
    const failed = [];
    for (const [relativePath, expected] of Object.entries(checksums.checksums)) {
      const filePath = path.resolve(packageRoot, relativePath);
      const relative = path.relative(packageRoot, filePath);
      if (relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(filePath)) {
        failed.push(relativePath);
      } else if (await md5(filePath) !== expected) {
        failed.push(relativePath);
      }
    }
    if (failed.length) throw new Error(`WordPress ${version} failed core file verification (${failed.slice(0, 5).join(', ')}).`);
    return Object.keys(checksums.checksums).length;
  }

  async ensureVersion(requestedVersion = 'latest') {
    const version = assertVersion(requestedVersion === 'latest'
      ? (this.defaultVersion || await this.getLatestVersion())
      : requestedVersion);
    const packagePath = path.join(this.cachePath, version);
    for (const candidate of [packagePath, this.bundledCachePath && path.join(this.bundledCachePath, version)].filter(Boolean)) {
      const marker = VERIFIED_MARKERS.map((name) => path.join(candidate, name)).find((file) => fs.existsSync(file));
      if (marker && fs.existsSync(path.join(candidate, 'wp-admin', 'index.php'))) {
        const verified = JSON.parse(fs.readFileSync(marker, 'utf8'));
        if (verified.version === version && verified.fileCount >= 100) return { version, packagePath: candidate, cached: true };
      }
    }

    fs.mkdirSync(this.cachePath, { recursive: true });
    fs.mkdirSync(this.tempPath, { recursive: true });
    const nonce = crypto.randomBytes(8).toString('hex');
    const archivePath = path.join(this.tempPath, `wordpress-${version}-${nonce}.zip`);
    const extractionPath = path.join(this.tempPath, `wordpress-${version}-${nonce}`);
    const archiveUrl = `https://wordpress.org/wordpress-${version}.zip`;
    try {
      this.logger?.info('wordpress-download-started', { version, archiveUrl });
      await download(archiveUrl, archivePath);
      this.logger?.info('wordpress-download-complete', { version, archivePath });
      fs.mkdirSync(extractionPath, { recursive: true });
      await extractZip(archivePath, extractionPath);
      this.logger?.info('wordpress-extraction-complete', { version });
      const sourcePath = path.join(extractionPath, 'wordpress');
      const versionFile = path.join(sourcePath, 'wp-includes', 'version.php');
      if (!fs.existsSync(versionFile)) throw new Error('The WordPress archive is missing core files.');
      const source = fs.readFileSync(versionFile, 'utf8');
      const sourceVersion = source.match(/\$wp_version\s*=\s*'([^']+)'/i)?.[1];
      if (sourceVersion !== version) throw new Error(`Expected WordPress ${version}, received ${sourceVersion || 'an unknown version'}.`);

      this.logger?.info('wordpress-checksum-verification-started', { version });
      const fileCount = await this.verifyPackage(sourcePath, version);
      this.logger?.info('wordpress-checksum-verification-complete', { version, fileCount });
      const stagingPath = `${packagePath}.staging-${nonce}`;
      fs.rmSync(stagingPath, { recursive: true, force: true });
      fs.cpSync(sourcePath, stagingPath, { recursive: true, errorOnExist: true, force: false });
      fs.writeFileSync(path.join(stagingPath, VERIFIED_MARKERS[0]), JSON.stringify({ version, fileCount, verifiedAt: new Date().toISOString() }, null, 2));
      fs.rmSync(packagePath, { recursive: true, force: true });
      fs.renameSync(stagingPath, packagePath);
      this.logger?.info('wordpress-package-verified', { version, fileCount });
      return { version, packagePath, cached: false };
    } finally {
      fs.rmSync(archivePath, { force: true });
      fs.rmSync(extractionPath, { recursive: true, force: true });
    }
  }

  async createSiteFiles(sitePath, version = 'latest') {
    const pkg = await this.ensureVersion(version);
    if (fs.existsSync(path.join(sitePath, 'wp-includes', 'version.php'))) {
      throw new Error('The destination already contains WordPress files.');
    }
    fs.mkdirSync(sitePath, { recursive: true });
    fs.cpSync(pkg.packagePath, sitePath, {
      recursive: true,
      filter: (source) => !VERIFIED_MARKERS.includes(path.basename(source))
    });
    return { version: pkg.version, sitePath };
  }
}

module.exports = { WordPressManager, assertVersion };