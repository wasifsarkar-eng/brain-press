const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(__dirname, '..');
const outputDirectory = process.argv[2] || 'release';
const outputPath = path.resolve(projectRoot, outputDirectory);
const relativeOutput = path.relative(projectRoot, outputPath);
if (!relativeOutput || relativeOutput.startsWith('..') || path.isAbsolute(relativeOutput)) {
  throw new Error('Smoke-test build directory must be inside the project.');
}
const appPath = path.join(outputPath, 'win-unpacked', 'Brain Press.exe');

async function main() {
  if (process.platform !== 'win32') throw new Error('The packaged-app smoke test is Windows-only.');
  if (!fs.existsSync(appPath)) throw new Error('Build the Windows package before running this smoke test.');

  const userDataPath = path.join(os.tmpdir(), `brainpress-smoke-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(userDataPath, { recursive: true });
  // Editors built on Electron (such as VS Code) export ELECTRON_RUN_AS_NODE to
  // their terminals, which would start Brain Press as plain Node instead of the app.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(appPath, [`--user-data-dir=${userDataPath}`, '--disable-gpu'], {
    cwd: path.dirname(appPath),
    env,
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Brain Press exited during startup with code ${code}. ${output}`));
      });
    });
    console.log('Packaged Brain Press stayed running through desktop startup.');
  } finally {
    if (child.exitCode === null && child.pid) {
      try {
        await execFileAsync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
      } catch {
        child.kill();
      }
      await new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(resolve, 5000);
        timer.unref?.();
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    try {
      fs.rmSync(userDataPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.warn(`Temporary smoke-test data could not be removed: ${error.message}`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});