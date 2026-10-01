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
  assert.match(status, /## No commits yet|## master|## main/);
  await git.connectRemote(folderPath, 'https://github.com/example/brainpress-test.git');
  const remote = await git.run(['remote', 'get-url', 'origin'], folderPath);
  assert.equal(remote, 'https://github.com/example/brainpress-test.git');
});