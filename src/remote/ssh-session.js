const crypto = require('node:crypto');
const fs = require('node:fs');
const { Transform } = require('node:stream');
const { Client } = require('ssh2');

const STDERR_LIMIT = 64 * 1024;
const STDOUT_LIMIT = 8 * 1024 * 1024;

// Matches the SHA256 fingerprint format OpenSSH and cPanel display.
function hostKeyFingerprint(key) {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

class HostKeyError extends Error {
  constructor(kind, fingerprint, expected) {
    super(kind === 'unknown'
      ? `Brain Press has not seen this server before. Its SSH fingerprint is ${fingerprint}.`
      : `The server's SSH fingerprint changed from ${expected} to ${fingerprint}. Brain Press stopped to protect your credentials. If your host changed servers, remove and re-add the account.`);
    this.name = 'HostKeyError';
    this.kind = kind;
    this.fingerprint = fingerprint;
    this.expected = expected || null;
  }
}

class RemoteCommandError extends Error {
  constructor(code, stderr) {
    const reported = String(stderr || '').split(/\r?\n/).reverse().find((line) => line.startsWith('BRAINPRESS_ERROR:'));
    const detail = reported ? reported.slice('BRAINPRESS_ERROR:'.length).trim() : String(stderr || '').trim().split(/\r?\n/).slice(-4).join('\n');
    super(detail || `The remote command exited with code ${code}.`);
    this.name = 'RemoteCommandError';
    this.code = code;
    this.stderr = stderr;
  }
}

function appendCapped(current, chunk, limit) {
  const next = current + chunk;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

class SshSession {
  constructor({ logger, clientFactory = () => new Client() } = {}) {
    this.logger = logger;
    this.clientFactory = clientFactory;
    this.client = null;
    this.closed = false;
  }

  // expectedFingerprint pins the host key. When it is null the connection is
  // refused with a HostKeyError carrying the fingerprint for the user to verify.
  connect({ host, port = 22, username, password, privateKey, passphrase, expectedFingerprint, readyTimeout = 20000 }) {
    return new Promise((resolve, reject) => {
      const client = this.clientFactory();
      let hostKeyFailure = null;
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) {
          client.end();
          reject(error);
        } else {
          resolve(this);
        }
      };

      client.once('ready', () => {
        this.client = client;
        client.on('close', () => { this.closed = true; });
        finish(null);
      });
      client.once('error', (error) => finish(hostKeyFailure || new Error(friendlyConnectError(error, { host, port }))));
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, respond) => {
        respond(prompts.map(() => password || ''));
      });
      client.connect({
        host,
        port,
        username,
        password: password || undefined,
        privateKey: privateKey || undefined,
        passphrase: passphrase || undefined,
        tryKeyboard: Boolean(password),
        readyTimeout,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
        hostVerifier: (key) => {
          const fingerprint = hostKeyFingerprint(key);
          if (fingerprint === expectedFingerprint) return true;
          hostKeyFailure = new HostKeyError(expectedFingerprint ? 'mismatch' : 'unknown', fingerprint, expectedFingerprint);
          return false;
        }
      });
    });
  }

  get isOpen() {
    return Boolean(this.client) && !this.closed;
  }

  // Runs one command. stdin may be a string, Buffer, or readable stream;
  // stdout may be a writable stream for large output such as archives.
  exec(command, { stdin, stdout, onStdoutBytes } = {}) {
    if (!this.isOpen) return Promise.reject(new Error('The SSH connection is closed.'));
    return new Promise((resolve, reject) => {
      this.client.exec(command, (error, channel) => {
        if (error) {
          reject(error);
          return;
        }
        let capturedStdout = '';
        let capturedStderr = '';
        let exitCode = null;
        let exitSignal = null;
        let failed = null;
        let outputDone = !stdout;

        channel.stderr.setEncoding('utf8').on('data', (chunk) => {
          capturedStderr = appendCapped(capturedStderr, chunk, STDERR_LIMIT);
        });
        if (stdout) {
          channel.on('data', (chunk) => onStdoutBytes?.(chunk.length));
          channel.pipe(stdout);
          stdout.once('error', (streamError) => {
            failed = streamError;
            channel.close();
          });
          stdout.once('finish', () => {
            outputDone = true;
            maybeFinish();
          });
        } else {
          channel.setEncoding('utf8').on('data', (chunk) => {
            onStdoutBytes?.(Buffer.byteLength(chunk));
            capturedStdout = appendCapped(capturedStdout, chunk, STDOUT_LIMIT);
          });
        }
        channel.once('exit', (code, signal) => {
          exitCode = code;
          exitSignal = signal || null;
        });
        let channelClosed = false;
        channel.once('close', () => {
          channelClosed = true;
          maybeFinish();
        });

        function maybeFinish() {
          if (!channelClosed || !outputDone) return;
          if (failed) reject(failed);
          else if (exitCode === 0) resolve({ code: 0, stdout: capturedStdout, stderr: capturedStderr });
          else reject(new RemoteCommandError(exitCode ?? exitSignal ?? 'unknown', capturedStderr));
        }

        if (stdin === undefined || stdin === null) {
          channel.end();
        } else if (typeof stdin === 'string' || Buffer.isBuffer(stdin)) {
          channel.end(stdin);
        } else {
          stdin.once('error', (streamError) => {
            failed = streamError;
            channel.close();
          });
          stdin.pipe(channel);
        }
      });
    });
  }

  // Scripts are sent on stdin to `sh -s` so secrets such as database
  // passwords never appear in a process argument list on the server.
  runScript(script, options = {}) {
    return this.exec('sh -s', { ...options, stdin: script });
  }

  // Streams a local file into a path relative to the remote home directory.
  async upload(localPath, remoteRelativePath, { onBytes } = {}) {
    // Counting happens in a pass-through that buffers until the channel opens;
    // a 'data' listener on the file would start it flowing and drop chunks.
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        onBytes?.(chunk.length);
        callback(null, chunk);
      }
    });
    const input = fs.createReadStream(localPath);
    input.once('error', (error) => counter.destroy(error));
    input.pipe(counter);
    await this.exec(`cd "$HOME" && umask 077 && cat > '${remoteRelativePath.replace(/'/g, `'\\''`)}'`, { stdin: counter });
  }

  close() {
    if (this.client && !this.closed) this.client.end();
    this.closed = true;
  }
}

function friendlyConnectError(error, { host, port }) {
  const message = String(error?.message || error);
  if (/All configured authentication methods failed/i.test(message)) {
    return 'The server rejected the username, password, or SSH key. Check the cPanel username and that SSH access is enabled for this account.';
  }
  if (error?.code === 'ENOTFOUND') return `The server name ${host} could not be found.`;
  if (error?.code === 'ECONNREFUSED') return `Nothing accepted an SSH connection on ${host}:${port}. Check the SSH port your host uses (it is often not 22).`;
  if (error?.code === 'ETIMEDOUT' || /Timed out while waiting for handshake/i.test(message)) {
    return `Connecting to ${host}:${port} timed out. The SSH port may be blocked or wrong.`;
  }
  if (/Cannot parse privateKey|Encrypted private key detected/i.test(message)) {
    return 'The SSH private key could not be read. Check the key file and its passphrase.';
  }
  return message;
}

module.exports = { HostKeyError, RemoteCommandError, SshSession, hostKeyFingerprint };
