const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { extractZip } = require('../src/runtime/safe-zip');
const { WordPressManager } = require('../src/runtime/wordpress-manager');

const projectRoot = path.resolve(__dirname, '..');
const cachePath = path.join(projectRoot, 'build', 'cache');
const runtimePath = path.join(projectRoot, 'build', 'runtime');
// PHP 8.4 is the default (runtime/php). The older versions let each site run
// on the PHP its live server uses (runtime/php-8.1 ... php-8.3). Hashes are
// the official ones from windows.php.net/downloads/releases/releases.json.
const extraPhpVersions = [
  { minor: '8.1', version: '8.1.34', build: 'vs16', sha256: '9cfe246cb144076c16f5913a3ef88a474c3dd7e60f0f0c8bb95faf68674016cc' },
  { minor: '8.2', version: '8.2.34', build: 'vs16', sha256: '03249b5c9414c6dbe30276f4a7598bd9d2a7417ee81f709b06b99e9c4a2aff4f' },
  { minor: '8.3', version: '8.3.35', build: 'vs16', sha256: '25a8e2ac9ff30f1d768d1447c09a600617fa6e6082729f6e95f008b59c91fe45' }
];

const runtimes = [
  {
    name: 'php',
    minor: '8.4',
    version: '8.4.26',
    url: 'https://downloads.php.net/~windows/releases/php-8.4.26-nts-Win32-vs17-x64.zip',
    sha256: 'da68394f9193b7f6b89d0c76861a4034ae10efee7fd55a7255d8118c2acf70d7',
    executable: path.join('php.exe'),
    license: ['license.txt', 'license']
  },
  ...extraPhpVersions.map(({ minor, version, build, sha256 }) => ({
    name: `php-${minor}`,
    minor,
    version,
    url: `https://downloads.php.net/~windows/releases/php-${version}-nts-Win32-${build}-x64.zip`,
    sha256,
    executable: path.join('php.exe'),
    license: ['license.txt', 'license']
  })),
  {
    name: 'mariadb',
    version: '11.8.9',
    url: 'https://archive.mariadb.org/mariadb-11.8.9/winx64-packages/mariadb-11.8.9-winx64.zip',
    sha256: '830c46727d9278eae212ae3eca44eeb9e71b2a68704e95f344a64fba7b1963f5',
    executable: path.join('bin', 'mariadbd.exe'),
    license: ['COPYING', 'LICENSE']
  },
  {
    name: 'git',
    version: '2.55.0.5',
    url: 'https://github.com/git-for-windows/git/releases/download/v2.55.0.windows.5/MinGit-2.55.0.5-64-bit.zip',
    sha256: '56d7b226b7693196cfc71fef26568f536c4a021ab6c37ff2db4287bed908e96e',
    executable: path.join('cmd', 'git.exe'),
    license: ['COPYING', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']
  }
];

function download(url, destination, redirects = 0) {
  if (redirects > 5) return Promise.reject(new Error(`Too many redirects while downloading ${url}`));
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'BrainPress-runtime-builder' } }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        resolve(download(new URL(response.headers.location, url).toString(), destination, redirects + 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Download failed with HTTP ${response.statusCode}: ${url}`));
        return;
      }
      const file = fs.createWriteStream(destination);
      response.pipe(file);
      file.once('finish', () => file.close(resolve));
      file.once('error', (error) => {
        file.close(() => fs.rm(destination, { force: true }, () => reject(error)));
      });
    });
    request.once('error', reject);
  });
}

// WP-CLI runs locally with the bundled PHP to rewrite URLs safely in serialized
// WordPress data when pulling from and pushing to cPanel.
const wpCli = {
  version: '2.12.0',
  url: 'https://github.com/wp-cli/wp-cli/releases/download/v2.12.0/wp-cli-2.12.0.phar',
  sha256: 'ce34ddd838f7351d6759068d09793f26755463b4a4610a5a5c0a97b68220d85c'
};

async function prepareWpCli() {
  const cached = path.join(cachePath, `wp-cli-${wpCli.version}.phar`);
  if (!fs.existsSync(cached)) {
    console.log(`Downloading WP-CLI ${wpCli.version}...`);
    await download(wpCli.url, cached);
  }
  if (await checksum(cached) !== wpCli.sha256) {
    fs.rmSync(cached, { force: true });
    throw new Error('WP-CLI archive checksum mismatch; refusing to package it.');
  }
  const destination = path.join(runtimePath, 'wp-cli');
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(cached, path.join(destination, 'wp-cli.phar'));
  console.log(`Verified and staged WP-CLI ${wpCli.version}.`);
}

async function checksum(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', resolve);
  });
  return hash.digest('hex');
}

function findRuntimeRoot(stagingPath, expectedExecutable) {
  const direct = path.join(stagingPath, expectedExecutable);
  if (fs.existsSync(direct)) return stagingPath;
  for (const entry of fs.readdirSync(stagingPath, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(stagingPath, entry.name);
    if (fs.existsSync(path.join(candidate, expectedExecutable))) return candidate;
  }
  throw new Error(`The runtime archive did not contain ${expectedExecutable}.`);
}

function folderSize(directory) {
  let total = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const candidate = path.join(directory, entry.name);
    total += entry.isDirectory() ? folderSize(candidate) : fs.statSync(candidate).size;
  }
  return total;
}

function findLicense(runtimeRoot, names) {
  const expected = new Set(names.map((name) => name.toLowerCase()));
  const pending = [runtimeRoot];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const candidate = path.join(directory, entry.name);
      if (entry.isFile() && expected.has(entry.name.toLowerCase())) return candidate;
      if (entry.isDirectory()) pending.push(candidate);
    }
  }
  return null;
}

async function prepareRuntime(runtime) {
  const archivePath = path.join(cachePath, `${runtime.name}-${runtime.version}-win-x64.zip`);
  const destination = path.join(runtimePath, runtime.name);
  fs.mkdirSync(cachePath, { recursive: true });
  fs.mkdirSync(runtimePath, { recursive: true });

  if (!fs.existsSync(archivePath)) {
    console.log(`Downloading ${runtime.name} ${runtime.version}...`);
    await download(runtime.url, archivePath);
  }
  const actualHash = await checksum(archivePath);
  if (actualHash !== runtime.sha256) {
    fs.rmSync(archivePath, { force: true });
    throw new Error(`${runtime.name} archive checksum mismatch; refusing to package it.`);
  }

  const stagingPath = path.join(runtimePath, `${runtime.name}-staging`);
  fs.rmSync(stagingPath, { recursive: true, force: true });
  fs.mkdirSync(stagingPath, { recursive: true });
  await extractZip(archivePath, stagingPath);
  const sourceRoot = findRuntimeRoot(stagingPath, runtime.executable);
  const licensePath = findLicense(sourceRoot, runtime.license);
  if (!licensePath) throw new Error(`${runtime.name} archive is missing its upstream license notice.`);

  fs.rmSync(destination, { recursive: true, force: true });
  fs.cpSync(sourceRoot, destination, { recursive: true, errorOnExist: true, force: false });
  if (!fs.existsSync(path.join(destination, runtime.executable))) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw new Error(`${runtime.name} runtime did not copy completely into its final directory.`);
  }
  fs.rmSync(stagingPath, { recursive: true, force: true });
  console.log(`Verified and staged ${runtime.name} ${runtime.version}.`);
}

// The MariaDB zip carries debug symbols, link libraries, headers, backup and
// RocksDB tools, and byte-identical copies of each mariadb-* tool under its old
// mysql* name. Brain Press uses none of them; removing them (about 190 MB) is
// what keeps the installer within NSIS's size limit with four PHP versions.
// License and notice files are untouched.
function pruneMariaDb(root) {
  const bin = path.join(root, 'bin');
  const remove = new Set(['mariabackup.exe', 'mariadb-backup.exe', 'mbstream.exe', 'myrocks_hotbackup', 'sst_dump.exe', 'mariadb-ldb.exe', 'mysql_ldb.exe']);
  let removedBytes = 0;
  const drop = (file) => {
    removedBytes += fs.statSync(file).size;
    fs.rmSync(file, { force: true });
  };
  for (const name of fs.readdirSync(bin)) {
    const file = path.join(bin, name);
    if (remove.has(name) || /\.(pdb|lib)$/i.test(name)) {
      drop(file);
      continue;
    }
    // mysqldump.exe is the same file as mariadb-dump.exe, and so on.
    const modern = name.startsWith('mysql') ? name.replace(/^mysql_?/, 'mariadb-').replace(/^mariadb-\.exe$/, 'mariadb.exe') : null;
    if (modern && modern !== name && fs.existsSync(path.join(bin, modern))
      && fs.readFileSync(file).equals(fs.readFileSync(path.join(bin, modern)))) {
      drop(file);
    }
  }
  const include = path.join(root, 'include');
  if (fs.existsSync(include)) {
    removedBytes += folderSize(include);
    fs.rmSync(include, { recursive: true, force: true });
  }
  for (const required of ['mariadbd.exe', 'mariadb.exe', 'mariadb-dump.exe', 'mariadb-install-db.exe', 'server.dll']) {
    if (!fs.existsSync(path.join(bin, required))) throw new Error(`Pruning removed MariaDB's ${required}.`);
  }
  console.log(`Removed ${(removedBytes / 1048576).toFixed(1)} MB of MariaDB files Brain Press does not use.`);
}

function stagePhpRuntimeLibraries(phpRoot) {
  const mariadbBin = path.join(runtimePath, 'mariadb', 'bin');
  const libraries = [
    'concrt140.dll', 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll',
    'msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'
  ];
  for (const library of libraries) {
    const source = path.join(mariadbBin, library);
    if (!fs.existsSync(source)) throw new Error(`MariaDB runtime is missing Microsoft runtime library ${library}.`);
    fs.copyFileSync(source, path.join(phpRoot, library));
  }
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('The current runtime bundle supports Windows x64 builds only.');
  }
  for (const runtime of runtimes) await prepareRuntime(runtime);
  pruneMariaDb(path.join(runtimePath, 'mariadb'));
  for (const runtime of runtimes.filter((entry) => entry.minor)) stagePhpRuntimeLibraries(path.join(runtimePath, runtime.name));
  await prepareWpCli();
  const wordpressManager = new WordPressManager({
    cachePath: path.join(runtimePath, 'wordpress'),
    tempPath: path.join(cachePath, 'wordpress-temp')
  });
  console.log('Downloading and verifying the current stable WordPress core...');
  const wordpress = await wordpressManager.ensureVersion('latest');
  const wordpressLicensePath = path.join(runtimePath, 'wordpress', wordpress.version, 'license.txt');
  if (!fs.existsSync(wordpressLicensePath)) {
    throw new Error(`The WordPress ${wordpress.version} package is missing its GPL license notice.`);
  }
  fs.writeFileSync(path.join(runtimePath, 'runtime-manifest.json'), JSON.stringify({
    target: 'win32-x64',
    runtimes: [
      ...runtimes.map(({ name, minor, version, url, sha256 }) => ({ name, ...(minor ? { minor } : {}), version, url, sha256 })),
      { name: 'wp-cli', ...wpCli }
    ],
    wordpressVersion: wordpress.version,
    phpVersions: runtimes.filter((entry) => entry.minor).map(({ name, minor, version }) => ({ minor, version, folder: name, sizeBytes: folderSize(path.join(runtimePath, name)) }))
  }, null, 2));
  for (const runtime of runtimes.filter((entry) => entry.minor)) {
    const archive = fs.statSync(path.join(cachePath, `${runtime.name}-${runtime.version}-win-x64.zip`)).size;
    console.log(`PHP ${runtime.version}: ${(archive / 1048576).toFixed(1)} MB download, ${(folderSize(path.join(runtimePath, runtime.name)) / 1048576).toFixed(1)} MB installed.`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});