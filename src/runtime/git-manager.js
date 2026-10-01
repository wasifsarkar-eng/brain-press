const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const STAGING = 'staging';
const MAIN = 'main';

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
      // WordPress core has deep paths (wp-includes/php-ai-client/...), which
      // pass Windows' 260-character limit inside long workspace folders.
      const result = await execFileAsync(this.executable, ['-c', 'core.longpaths=true', ...args], {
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

  // New repositories start on the `staging` branch; `main` receives work
  // through mergeStagingIntoMain().
  async init(folderPath) {
    await this.run(['init', `--initial-branch=${STAGING}`], folderPath);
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

  async currentBranch(folderPath) {
    return this.run(['symbolic-ref', '--short', 'HEAD'], folderPath);
  }

  async branchExists(folderPath, branch) {
    try {
      await this.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], folderPath);
      return true;
    } catch {
      return false;
    }
  }

  async hasCommits(folderPath) {
    try {
      await this.run(['rev-parse', '--verify', '--quiet', 'HEAD'], folderPath);
      return true;
    } catch {
      return false;
    }
  }

  // Branch facts the Git panel needs.
  async branchInfo(folderPath) {
    const current = await this.currentBranch(folderPath);
    const [staging, main, master, commits] = await Promise.all([
      this.branchExists(folderPath, STAGING), this.branchExists(folderPath, MAIN), this.branchExists(folderPath, 'master'), this.hasCommits(folderPath)
    ]);
    return { current, staging, main, master, hasCommits: commits };
  }

  // Repositories created before Brain Press 0.6.3 work on `master`.
  async renameMasterToStaging(folderPath) {
    const info = await this.branchInfo(folderPath);
    if (info.staging) throw new Error('This repository already has a staging branch.');
    if (info.current !== 'master' && !info.master) throw new Error('This repository has no master branch to rename.');
    await this.run(['branch', '-m', 'master', STAGING], folderPath);
    return this.status(folderPath);
  }

  async isClean(folderPath) {
    return (await this.run(['status', '--porcelain'], folderPath)) === '';
  }

  // Brings main up to date with staging: a fast-forward when main has no
  // commits of its own, otherwise a merge commit. On a conflict the merge is
  // aborted and the conflicting files are reported; the repository is always
  // left on staging, never half-merged. With `push`, both branches go to origin.
  async mergeStagingIntoMain(folderPath, { push = false } = {}) {
    const info = await this.branchInfo(folderPath);
    if (!info.hasCommits) throw new Error('Commit your work on staging before merging it into main.');
    if (!info.staging) throw new Error(info.master ? 'Rename master to staging first.' : 'This repository has no staging branch yet.');
    if (info.current !== STAGING) throw new Error(`Switch to the staging branch first (you are on ${info.current}).`);
    if (!await this.isClean(folderPath)) throw new Error('You have uncommitted changes. Commit them on staging before merging into main.');

    let result;
    if (!info.main) {
      await this.run(['branch', MAIN, STAGING], folderPath);
      result = { outcome: 'created', conflicts: [] };
    } else {
      const fastForward = await this.run(['merge-base', '--is-ancestor', MAIN, STAGING], folderPath).then(() => true, () => false);
      if (fastForward) {
        // main is behind staging: move it without touching the working folder.
        await this.run(['branch', '-f', MAIN, STAGING], folderPath);
        result = { outcome: 'fast-forward', conflicts: [] };
      } else {
        result = await this.mergeWithCommit(folderPath);
      }
    }
    if (result.outcome !== 'conflict' && push) {
      await this.run(['push', '-u', 'origin', `${STAGING}:${STAGING}`, `${MAIN}:${MAIN}`], folderPath, { timeout: 300000 });
      result.pushed = true;
    }
    return { ...result, status: await this.status(folderPath) };
  }

  async mergeWithCommit(folderPath) {
    await this.run(['checkout', '--quiet', MAIN], folderPath);
    try {
      await this.run(['merge', '--no-ff', '--no-edit', '-m', `Merge ${STAGING} into ${MAIN}`, STAGING], folderPath);
      return { outcome: 'merged', conflicts: [] };
    } catch (error) {
      const conflicts = (await this.run(['diff', '--name-only', '--diff-filter=U'], folderPath).catch(() => ''))
        .split(/\r?\n/).filter(Boolean);
      if (fs.existsSync(path.join(folderPath, '.git', 'MERGE_HEAD'))) await this.run(['merge', '--abort'], folderPath);
      if (!conflicts.length) throw error;
      return { outcome: 'conflict', conflicts };
    } finally {
      await this.run(['checkout', '--quiet', STAGING], folderPath);
    }
  }

  async version() {
    return this.run(['--version'], this.gitRoot);
  }
}

module.exports = { GitManager, MAIN, STAGING, normalizeRemoteUrl };