// One SSH connection per cPanel account, opened on demand and closed when idle.
// Work for the same account runs one operation at a time, because shared hosts
// cap concurrent processes per account; different accounts run in parallel.
class SessionPool {
  constructor({ openSession, idleMs = 60000 }) {
    this.openSession = openSession;
    this.idleMs = idleMs;
    this.sessions = new Map();
    this.queues = new Map();
    this.idleTimers = new Map();
  }

  run(account, operation) {
    const previous = this.queues.get(account.id) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.runNow(account, operation));
    const settled = next.catch(() => {});
    this.queues.set(account.id, settled);
    settled.then(() => {
      if (this.queues.get(account.id) === settled) this.queues.delete(account.id);
    });
    return next;
  }

  async runNow(account, operation) {
    clearTimeout(this.idleTimers.get(account.id));
    let session = this.sessions.get(account.id);
    if (!session?.isOpen) {
      session = await this.openSession(account);
      this.sessions.set(account.id, session);
    }
    try {
      return await operation(session);
    } catch (error) {
      if (!session.isOpen) this.sessions.delete(account.id);
      throw error;
    } finally {
      const timer = setTimeout(() => this.close(account.id), this.idleMs);
      timer.unref?.();
      this.idleTimers.set(account.id, timer);
    }
  }

  close(accountId) {
    clearTimeout(this.idleTimers.get(accountId));
    this.idleTimers.delete(accountId);
    this.sessions.get(accountId)?.close();
    this.sessions.delete(accountId);
  }

  closeAll() {
    for (const accountId of [...this.sessions.keys()]) this.close(accountId);
  }
}

module.exports = { SessionPool };
