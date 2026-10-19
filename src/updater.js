// Automatic updates.
//
// You publish a new version by building it and copying three files from
// release/ to the update folder on your own server:
//   latest.yml, Brain-Press-<version>-x64.exe, and its .blockmap
// Every installed copy checks that folder, downloads a newer build in the
// background, and installs it when the app next quits. Nobody has to fetch an
// installer by hand.
//
// The update address lives in package.json under build.publish, so a build
// carries it and there is nothing to configure on each machine.

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;   // a quiet check four times a day
const FIRST_CHECK_MS = 30 * 1000;            // let the app settle before the first

class Updater {
  // `updater` is electron-updater's autoUpdater; it is passed in so this can be
  // tested without Electron.
  constructor({ updater, isPackaged, currentVersion, logger = {}, onChange = () => {} }) {
    this.updater = updater;
    this.isPackaged = isPackaged;
    this.currentVersion = currentVersion;
    this.logger = logger;
    this.onChange = onChange;
    this.timer = null;

    this.state = {
      // idle | checking | available | downloading | ready | current | error | unsupported
      status: isPackaged ? 'idle' : 'unsupported',
      version: null,
      percent: 0,
      error: null,
      checkedAt: null
    };
  }

  // What Settings shows.
  snapshot() {
    return { ...this.state, currentVersion: this.currentVersion };
  }

  set(changes) {
    this.state = { ...this.state, ...changes };
    this.onChange(this.snapshot());
  }

  start() {
    // A development run has no published build to compare against, and
    // electron-updater refuses to run there.
    if (!this.isPackaged || !this.updater) return;

    this.updater.autoDownload = true;
    this.updater.autoInstallOnAppQuit = true;

    this.updater.on('checking-for-update', () => this.set({ status: 'checking', error: null }));
    this.updater.on('update-available', (info) => {
      this.logger.info?.('update-available', { version: info?.version });
      this.set({ status: 'downloading', version: info?.version || null, percent: 0, error: null });
    });
    this.updater.on('update-not-available', () => this.set({ status: 'current', checkedAt: Date.now(), error: null }));
    this.updater.on('download-progress', (progress) => this.set({ status: 'downloading', percent: Math.round(progress?.percent || 0) }));
    this.updater.on('update-downloaded', (info) => {
      this.logger.info?.('update-downloaded', { version: info?.version });
      this.set({ status: 'ready', version: info?.version || this.state.version, percent: 100, error: null });
    });
    this.updater.on('error', (error) => {
      // A server that cannot be reached must not interrupt anyone's work; it is
      // recorded and the next check tries again.
      this.logger.warn?.('update-check-failed', { message: error?.message });
      this.set({ status: 'error', error: describeUpdateError(error) });
    });

    setTimeout(() => this.check(), FIRST_CHECK_MS).unref?.();
    this.timer = setInterval(() => this.check(), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  async check({ byHand = false } = {}) {
    if (!this.isPackaged || !this.updater) {
      if (byHand) this.set({ status: 'unsupported', error: 'Updates only work in an installed copy, not a development run.' });
      return this.snapshot();
    }
    // A build already waiting to install does not need checking again.
    if (this.state.status === 'downloading' || this.state.status === 'ready') return this.snapshot();
    try {
      await this.updater.checkForUpdates();
    } catch (error) {
      this.logger.warn?.('update-check-failed', { message: error?.message });
      this.set({ status: 'error', error: describeUpdateError(error) });
    }
    return this.snapshot();
  }

  // Quits and installs the waiting build. Called when the user agrees.
  installNow() {
    if (this.state.status !== 'ready' || !this.updater) return false;
    this.updater.quitAndInstall(false, true);
    return true;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// Turns electron-updater's wording into something an employee can act on.
function describeUpdateError(error) {
  const message = String(error?.message || error || 'Unknown error');
  if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|net::/i.test(message)) {
    return 'Could not reach the update server. Brain Press will try again later.';
  }
  if (/404/.test(message)) {
    return 'No update information was found on the update server.';
  }
  if (/signature|signed/i.test(message)) {
    return 'The downloaded update did not pass its signature check and was not installed.';
  }
  return message;
}

module.exports = { Updater, describeUpdateError, CHECK_EVERY_MS };
