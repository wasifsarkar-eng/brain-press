const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

function normalizeRemoteUrl(rawUrl) {
  let remoteUrl = String(rawUrl || '').trim();
  remoteUrl = remoteUrl.replace(/^git\s+clone\s+/i, '').replace(/^(["'])(.*)\1$/, '$2').trim();
  if (!remoteUrl) throw new Error('Enter a Git remote URL, such as https://github.com/owner/repo.git.');

  if (/^git@[^:\s/]+:.+$/i.test(remoteUrl)) return remoteUrl;
  if (/^[a-z0-9.-]+\.[a-z]{2,}\/[^\s]+$/i.test(remoteUrl)) remoteUrl = `https://${remoteUrl}`;

  let parsed;
  try {
    parsed = new URL(remoteUrl);
  } catch {
    throw new Error('Use an HTTPS URL, an ssh:// URL, or git@host:path format.');
  }
  if (!['https:', 'ssh:'].includes(parsed.protocol) || !parsed.hostname || !parsed.pathname || parsed.pathname === '/') {
    throw new Error('Use an HTTPS URL, an ssh:// URL, or git@host:path format.');
  }
  if (parsed.username && parsed.protocol === 'https:') {
    throw new Error('Do not include passwords or access tokens in the remote URL. Use Git Credential Manager instead.');
  }
  return remoteUrl;
}

class GitManager {
  constructor({ gitRoot, logger }) {
    this.gitRoot = path.resolve(gitRoot);
    this.executable = path.join(this.gitRoot, 'cmd', 'git.exe');
    this.env = {
      ...process.env,
      PATH: [path.join(this.gitRoot, 'mingw64', 'bin'), path.join(this.gitRoot, 'cmd'), process.env.PATH || ''].join(path.delimiter),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0'
    };
    this.logger = logger;
  }

  async run(args, cwd, { timeout = 120000 } = {}) {
    if (!fs.existsSync(this.executable)) throw new Error('Brain Press Git runtime is missing. Reinstall or repair Brain Press.');
    if (!path.isAbsolute(cwd) || !fs.existsSync(cwd)) throw new Error('The Git project folder is unavailable.');
    try {
      const result = await execFileAsync(this.executable, args, {
        cwd: path.resolve(cwd),
        env: this.env,
        windowsHide: true,
        timeout,
        maxBuffer: 1024 * 1024
      });
      return (result.stdout || result.stderr || '').trim();
    } catch (error) {
      const detail = String(error.stderr || error.stdout || error.message).trim();
      this.logger?.warn('git-command-failed', { args: args.slice(0, 2), cwd, detail });
      throw new Error(detail);
    }
  }

  async init(folderPath) {
    await this.run(['init'], folderPath);
    for (const [key, value] of [['user.name', 'Brain Press User'], ['user.email', 'brainpress@localhost.invalid']]) {
      try {
        await this.run(['config', '--get', key], folderPath);
      } catch {
        await this.run(['config', key, value], folderPath);
      }
    }
    await this.run(['config', 'credential.helper', 'manager'], folderPath);
    return this.status(folderPath);
  }

  async status(folderPath) {
    return this.run(['status', '--short', '--branch'], folderPath);
  }

  async connectRemote(folderPath, rawUrl) {
    const remoteUrl = normalizeRemoteUrl(rawUrl);
    try {
      await this.run(['remote', 'get-url', 'origin'], folderPath);
      await this.run(['remote', 'set-url', 'origin', remoteUrl], folderPath);
    } catch (error) {
      if (error.message.includes('not a git repository')) throw error;
      await this.run(['remote', 'add', 'origin', remoteUrl], folderPath);
    }
    return this.status(folderPath);
  }

  async commit(folderPath, rawMessage) {
    const message = String(rawMessage || '').trim();
    if (!message) throw new Error('Add a message for this commit.');
    await this.run(['add', '--all'], folderPath);
    await this.run(['commit', '-m', message], folderPath);
    return this.status(folderPath);
  }

  async push(folderPath) {
    await this.run(['push', '-u', 'origin', 'HEAD'], folderPath);
    return this.status(folderPath);
  }

  async pull(folderPath) {
    await this.run(['pull', '--ff-only'], folderPath);
    return this.status(folderPath);
  }

  async version() {
    return this.run(['--version'], this.gitRoot);
  }
}

module.exports = { GitManager, normalizeRemoteUrl };