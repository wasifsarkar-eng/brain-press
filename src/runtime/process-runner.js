const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function startProcess({ executable, args = [], cwd, env, logPath, onExit = () => {} }) {
  if (!path.isAbsolute(executable)) throw new TypeError('Runtime executable path must be absolute.');
  if (!Array.isArray(args) || args.some((argument) => typeof argument !== 'string')) {
    throw new TypeError('Runtime arguments must be an array of strings.');
  }
  if (!path.isAbsolute(cwd)) throw new TypeError('Runtime working directory must be absolute.');

  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  const child = spawn(executable, args, {
    cwd,
    env: { ...process.env, ...env },
    windowsHide: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.once('error', (error) => {
    logStream.write(`${new Date().toISOString()} spawn-error ${error.message}\n`);
  });
  child.once('close', (code, signal) => {
    logStream.end();
    onExit({ code, signal, pid: child.pid });
  });

  return child;
}

function waitForExit(child, timeoutMs = 10000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener('close', onClose);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();

    function onClose() {
      clearTimeout(timer);
      resolve(true);
    }

    child.once('close', onClose);
  });
}

async function stopProcess(child, timeoutMs = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  child.kill();
  if (await waitForExit(child, timeoutMs)) return true;

  if (process.platform === 'win32' && Number.isInteger(child.pid)) {
    const { execFile } = require('node:child_process');
    const { promisify } = require('node:util');
    try {
      await promisify(execFile)('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: timeoutMs
      });
      return waitForExit(child, timeoutMs);
    } catch {
      return false;
    }
  }
  return false;
}

module.exports = { startProcess, stopProcess, waitForExit };