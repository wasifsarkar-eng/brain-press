const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { GitManager } = require('./git-manager');

const gitRoot = path.resolve(__dirname, '../../build/runtime/git');
const runtimeAvailable = fs.existsSync(path.join(gitRoot, 'cmd', 'git.exe'));

test('bundled Git initializes, commits, reports status, and configures a remote without system Git', {
  skip: !runtimeAvailable && 'Verified MinGit bundle has not been staged.',
  timeout: 30000
}, async (context) => {
  const folderPath = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press Git integration '));
  context.after(() => fs.rmSync(folderPath, { recursive: true, force: true }));
  const git = new GitManager({ gitRoot });

  assert.match(await git.version(), /git version 2\.55\.0/);
  await git.init(folderPath);
  assert.equal(await git.run(['config', '--get', 'credential.helper'], folderPath), 'manager');
  fs.writeFileSync(path.join(folderPath, 'README.md'), '# Portable Git test\n');
  assert.match(await git.status(folderPath), /README\.md/);
  const status = await git.commit(folderPath, `Initial ${crypto.randomUUID()}`);
  assert.match(status, /## No commits yet on staging|## staging/);
  await git.connectRemote(folderPath, 'https://github.com/example/brainpress-test.git');
  const remote = await git.run(['remote', 'get-url', 'origin'], folderPath);
  assert.equal(remote, 'https://github.com/example/brainpress-test.git');
});
test('staging merges into main: create, fast-forward, merge commit, and a conflict that is fully aborted', {
  skip: !runtimeAvailable && 'Verified MinGit bundle has not been staged.',
  timeout: 60000
}, async (context) => {
  const folderPath = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press Git merge '));
  context.after(() => fs.rmSync(folderPath, { recursive: true, force: true }));
  const git = new GitManager({ gitRoot });
  const write = (file, text) => fs.writeFileSync(path.join(folderPath, file), text);
  const read = (file) => fs.readFileSync(path.join(folderPath, file), 'utf8');
  const branchHead = (branch) => git.run(['rev-parse', branch], folderPath);

  await git.init(folderPath);
  assert.equal(await git.currentBranch(folderPath), 'staging', 'new repositories start on staging');
  await assert.rejects(git.mergeStagingIntoMain(folderPath), /Commit your work/);
  write('style.css', 'body { color: black; }\n');
  await git.commit(folderPath, 'First');

  // 1. main does not exist yet: it is created at staging.
  let result = await git.mergeStagingIntoMain(folderPath);
  assert.equal(result.outcome, 'created');
  assert.equal(await branchHead('main'), await branchHead('staging'));

  // 2. main is behind: fast-forward, without leaving staging.
  write('style.css', 'body { color: navy; }\n');
  await git.commit(folderPath, 'Navy');
  result = await git.mergeStagingIntoMain(folderPath);
  assert.equal(result.outcome, 'fast-forward');
  assert.equal(await branchHead('main'), await branchHead('staging'));
  assert.equal(await git.currentBranch(folderPath), 'staging');

  // Uncommitted work is never merged.
  write('style.css', 'body { color: red; }\n');
  await assert.rejects(git.mergeStagingIntoMain(folderPath), /uncommitted changes/);
  await git.run(['checkout', '--', 'style.css'], folderPath);

  // 3. main has its own commit (a hotfix) that does not conflict: a merge commit.
  await git.run(['checkout', '--quiet', 'main'], folderPath);
  write('hotfix.txt', 'fixed on main\n');
  await git.commit(folderPath, 'Hotfix on main');
  await git.run(['checkout', '--quiet', 'staging'], folderPath);
  write('feature.txt', 'built on staging\n');
  await git.commit(folderPath, 'Feature on staging');
  result = await git.mergeStagingIntoMain(folderPath);
  assert.equal(result.outcome, 'merged');
  assert.equal(await git.currentBranch(folderPath), 'staging', 'back on staging after merging');
  const parents = (await git.run(['rev-list', '--parents', '-n', '1', 'main'], folderPath)).split(' ');
  assert.equal(parents.length, 3, 'main has a merge commit');
  assert.match(await git.run(['log', '-1', '--format=%s', 'main'], folderPath), /Merge staging into main/);
  assert.equal(await git.run(['show', 'main:feature.txt'], folderPath), 'built on staging');
  assert.equal(await git.run(['show', 'main:hotfix.txt'], folderPath), 'fixed on main');

  // 4. Both branches change the same line: the merge is aborted and reported.
  await git.run(['checkout', '--quiet', 'main'], folderPath);
  write('style.css', 'body { color: green; }\n');
  await git.commit(folderPath, 'Green on main');
  await git.run(['checkout', '--quiet', 'staging'], folderPath);
  write('style.css', 'body { color: purple; }\n');
  await git.commit(folderPath, 'Purple on staging');
  const mainBefore = await branchHead('main');
  result = await git.mergeStagingIntoMain(folderPath);
  assert.equal(result.outcome, 'conflict');
  assert.deepEqual(result.conflicts, ['style.css']);
  assert.equal(await git.currentBranch(folderPath), 'staging');
  assert.equal(await branchHead('main'), mainBefore, 'main is unchanged');
  assert.equal(fs.existsSync(path.join(folderPath, '.git', 'MERGE_HEAD')), false, 'no merge is left in progress');
  assert.equal(await git.isClean(folderPath), true);
  assert.equal(read('style.css'), 'body { color: purple; }\n', 'the working files are staging again');
});

test('a repository on master is renamed to staging', {
  skip: !runtimeAvailable && 'Verified MinGit bundle has not been staged.',
  timeout: 30000
}, async (context) => {
  const folderPath = fs.mkdtempSync(path.join(os.tmpdir(), 'Brain Press Git master '));
  context.after(() => fs.rmSync(folderPath, { recursive: true, force: true }));
  const git = new GitManager({ gitRoot });
  await git.run(['init', '--initial-branch=master'], folderPath);
  await git.run(['config', 'user.name', 'Test'], folderPath);
  await git.run(['config', 'user.email', 'test@example.invalid'], folderPath);
  fs.writeFileSync(path.join(folderPath, 'index.php'), '<?php\n');
  await git.commit(folderPath, 'Old work');
  assert.deepEqual(await git.branchInfo(folderPath), { current: 'master', staging: false, main: false, master: true, hasCommits: true });
  await assert.rejects(git.mergeStagingIntoMain(folderPath), /Rename master to staging first/);
  await git.renameMasterToStaging(folderPath);
  assert.deepEqual(await git.branchInfo(folderPath), { current: 'staging', staging: true, main: false, master: false, hasCommits: true });
  await assert.rejects(git.renameMasterToStaging(folderPath), /already has a staging branch/);

  // With push, both branches reach the remote.
  const remotePath = `${folderPath}-remote.git`;
  context.after(() => fs.rmSync(remotePath, { recursive: true, force: true }));
  fs.mkdirSync(remotePath);
  await git.run(['init', '--bare', '--initial-branch=staging'], remotePath);
  await git.run(['remote', 'add', 'origin', remotePath], folderPath);
  const result = await git.mergeStagingIntoMain(folderPath, { push: true });
  assert.equal(result.outcome, 'created');
  assert.equal(result.pushed, true);
  const remoteBranches = (await git.run(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], remotePath)).split(/\r?\n/).sort();
  assert.deepEqual(remoteBranches, ['main', 'staging']);
});
