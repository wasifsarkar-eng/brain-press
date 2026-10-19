const assert = require('node:assert/strict');
const test = require('node:test');
const { Updater, describeUpdateError } = require('./updater');

// Stands in for electron-updater: records what was asked of it and lets a test
// raise the same events the real one raises.
function fakeUpdater() {
  const handlers = new Map();
  return {
    autoDownload: null,
    autoInstallOnAppQuit: null,
    checks: 0,
    installed: null,
    on(event, handler) { handlers.set(event, handler); },
    emit(event, payload) { handlers.get(event)?.(payload); },
    async checkForUpdates() { this.checks += 1; },
    quitAndInstall(silent, forceRunAfter) { this.installed = { silent, forceRunAfter }; }
  };
}

const make = (overrides = {}) => {
  const updater = overrides.updater || fakeUpdater();
  const seen = [];
  const instance = new Updater({
    updater,
    isPackaged: overrides.isPackaged ?? true,
    currentVersion: '0.7.4',
    onChange: (snapshot) => seen.push(snapshot.status)
  });
  return { instance, updater, seen };
};

test('a development run reports that updates do not apply there', async () => {
  const { instance, updater } = make({ isPackaged: false });
  instance.start();
  assert.equal(instance.snapshot().status, 'unsupported');
  await instance.check({ byHand: true });
  assert.equal(updater.checks, 0, 'the real updater is never called');
  assert.match(instance.snapshot().error, /installed copy/);
});

test('an installed copy follows a new version from available to ready', () => {
  const { instance, updater } = make();
  instance.start();
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);

  updater.emit('checking-for-update');
  assert.equal(instance.snapshot().status, 'checking');

  updater.emit('update-available', { version: '0.7.5' });
  assert.equal(instance.snapshot().status, 'downloading');
  assert.equal(instance.snapshot().version, '0.7.5');

  updater.emit('download-progress', { percent: 42.6 });
  assert.equal(instance.snapshot().percent, 43);

  updater.emit('update-downloaded', { version: '0.7.5' });
  assert.equal(instance.snapshot().status, 'ready');
  assert.equal(instance.snapshot().percent, 100);
});

test('being up to date is reported, and the time of the check recorded', () => {
  const { instance, updater } = make();
  instance.start();
  updater.emit('update-not-available', {});
  assert.equal(instance.snapshot().status, 'current');
  assert.ok(instance.snapshot().checkedAt);
});

test('an unreachable update server never interrupts work', () => {
  const { instance, updater } = make();
  instance.start();
  updater.emit('error', new Error('getaddrinfo ENOTFOUND updates.example.com'));
  const state = instance.snapshot();
  assert.equal(state.status, 'error');
  assert.match(state.error, /Could not reach the update server/);
});

test('a downloaded update is only installed when it is ready, and keeps the app running after', () => {
  const { instance, updater } = make();
  instance.start();
  assert.equal(instance.installNow(), false, 'nothing to install yet');

  updater.emit('update-downloaded', { version: '0.7.5' });
  assert.equal(instance.installNow(), true);
  assert.deepEqual(updater.installed, { silent: false, forceRunAfter: true });
});

test('checking again is skipped while a build is downloading or waiting', async () => {
  const { instance, updater } = make();
  instance.start();
  updater.emit('update-available', { version: '0.7.5' });
  await instance.check({ byHand: true });
  assert.equal(updater.checks, 0, 'a download in flight is not disturbed');

  updater.emit('update-downloaded', { version: '0.7.5' });
  await instance.check({ byHand: true });
  assert.equal(updater.checks, 0, 'a build waiting to install is not re-checked');
});

test('update errors are explained in plain words', () => {
  assert.match(describeUpdateError(new Error('net::ERR_CONNECTION_REFUSED')), /Could not reach/);
  assert.match(describeUpdateError(new Error('HttpError: 404 Not Found')), /No update information/);
  assert.match(describeUpdateError(new Error('New version is not signed by the application owner')), /signature check/);
  assert.equal(describeUpdateError(new Error('something odd')), 'something odd');
});
