// App-side client for the no-SSH connector (server/connector/brainpress-connector.php).
//
// Two channels, mirroring how the connector is meant to work:
//   - FTPS moves files: it deploys the connector and its secret, uploads push
//     payloads, downloads pull payloads, and cleans up. (basic-ftp, loaded lazily.)
//   - HTTPS drives the connector: every call is signed with the per-site secret
//     (HMAC-SHA256 over `timestamp + "\n" + body`) and the connector verifies it.
//
// Bulk bytes go over FTPS; the HTTP calls only name files already on the server,
// so a shared host's HTTP upload-size and time limits never apply.
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const CONNECTOR_BASENAME = 'brainpress-connector.php';
const SECRET_BASENAME = 'brainpress-connector.secret';

function postJson(urlString, body, headers, timeoutMs = 120000) {
  const url = new URL(urlString);
  const transport = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers },
      timeout: timeoutMs
    }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('The connector did not respond in time.')));
    request.end(body);
  });
}

class ConnectorClient {
  // url: public address of the connector, e.g. https://site.com/brainpress-connector.php
  // secret: the per-site shared secret
  // ftp: { host, port, user, password, secure, remoteDir } — remoteDir is the
  //      site folder that holds wp-config.php, relative to the FTP login root.
  constructor({ url, secret, ftp, now = () => Date.now(), postImpl = postJson } = {}) {
    this.url = url || '';
    this.secret = secret || '';
    this.ftp = ftp || null;
    this.now = now;
    this.postImpl = postImpl;
  }

  sign(body) {
    const timestamp = Math.floor(this.now() / 1000).toString();
    const signature = crypto.createHmac('sha256', this.secret).update(`${timestamp}\n${body}`).digest('hex');
    return { timestamp, signature };
  }

  async call(action, params = {}) {
    if (!this.url) throw new Error('No connector URL is configured for this site.');
    const body = JSON.stringify({ action, ...params });
    const { timestamp, signature } = this.sign(body);
    const { status, text } = await this.postImpl(this.url, body, {
      'x-bp-timestamp': timestamp,
      'x-bp-signature': signature
    });
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (status !== 200 || data.ok !== true) {
      throw new Error(data.error || `The connector replied ${status}.`);
    }
    return data;
  }

  ping() { return this.call('ping'); }
  exportDatabase(out) { return this.call('export-db', { out }); }
  importDatabase(file) { return this.call('import-db', { file }); }
  archiveFiles(out, exclude = []) { return this.call('archive', { out, exclude }); }
  extractFiles(file) { return this.call('extract', { file }); }
  backup(dir) { return this.call('backup', { dir }); }
  remove() { return this.call('remove'); }

  // ---- File movement. The connector's folder is reached over FTPS, plain FTP,
  // or SFTP (SSH) depending on the account; SFTP suits hosts with SSH, FTPS/FTP
  // hosts without it. Libraries are loaded only when needed.

  transferKind() {
    const kind = (this.ftp?.transfer || '').toLowerCase();
    if (['sftp', 'ftp', 'ftps'].includes(kind)) return kind;
    return this.ftp?.secure === false ? 'ftp' : 'ftps';
  }

  // Uploads the connector and writes the secret next to wp-config.php.
  async deploy(connectorSourcePath) {
    const tempSecret = path.join(os.tmpdir(), `bp-secret-${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(tempSecret, this.secret, { mode: 0o600 });
    try {
      await this.putFiles([[connectorSourcePath, CONNECTOR_BASENAME], [tempSecret, SECRET_BASENAME]]);
    } finally {
      fs.rmSync(tempSecret, { force: true });
    }
  }

  uploadFile(localPath, remoteRelPath) {
    return this.putFiles([[localPath, remoteRelPath]]);
  }

  downloadFile(remoteRelPath, localPath) {
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    return this.transferKind() === 'sftp'
      ? this.sftpGet(remoteRelPath, localPath)
      : this.ftpGet(remoteRelPath, localPath);
  }

  putFiles(pairs) {
    return this.transferKind() === 'sftp' ? this.sftpPut(pairs) : this.ftpPut(pairs);
  }

  // ---- FTP / FTPS (basic-ftp)

  async withFtp(run) {
    if (!this.ftp) throw new Error('No FTP settings are configured for this site.');
    const { Client } = require('basic-ftp');
    const client = new Client(30000);
    client.ftp.verbose = false;
    try {
      await client.access({
        host: this.ftp.host,
        port: this.ftp.port || 21,
        user: this.ftp.user,
        password: this.ftp.password,
        secure: this.transferKind() === 'ftps',
        // Shared hosts often present a self-signed FTPS certificate.
        secureOptions: { rejectUnauthorized: false }
      });
      return await run(client);
    } finally {
      client.close();
    }
  }

  async ftpPut(pairs) {
    await this.withFtp(async (client) => {
      for (const [local, rel] of pairs) {
        const full = this.remotePath(rel);
        const slash = full.lastIndexOf('/');
        await client.cd('/');
        if (slash > 0) await client.ensureDir(full.slice(0, slash));
        await client.uploadFrom(local, full.slice(slash + 1));
      }
    });
  }

  ftpGet(remoteRel, localPath) {
    return this.withFtp(async (client) => {
      await client.cd('/');
      await client.downloadTo(localPath, this.remotePath(remoteRel));
    });
  }

  // ---- SFTP (ssh2)

  remotePath(rel) {
    const dir = (this.ftp?.remoteDir || '').replace(/^\/+|\/+$/g, '');
    return `${dir ? dir + '/' : ''}${String(rel).replace(/^\/+/, '')}`;
  }

  withSftp(run) {
    if (!this.ftp) throw new Error('No SFTP settings are configured for this site.');
    const { Client } = require('ssh2');
    return new Promise((resolve, reject) => {
      const conn = new Client();
      conn.on('ready', () => {
        conn.sftp((err, sftp) => {
          if (err) { conn.end(); return reject(err); }
          Promise.resolve(run(sftp)).then((value) => { conn.end(); resolve(value); }, (error) => { conn.end(); reject(error); });
        });
      });
      conn.on('error', reject);
      conn.connect({
        host: this.ftp.host,
        port: this.ftp.port || 22,
        username: this.ftp.user,
        password: this.ftp.password,
        readyTimeout: 20000
      });
    });
  }

  async sftpPut(pairs) {
    await this.withSftp(async (sftp) => {
      for (const [local, rel] of pairs) {
        const full = this.remotePath(rel);
        await sftpMkdirp(sftp, full.slice(0, full.lastIndexOf('/')));
        await new Promise((resolve, reject) => sftp.fastPut(local, full, (err) => (err ? reject(err) : resolve())));
      }
    });
  }

  sftpGet(remoteRel, localPath) {
    return this.withSftp((sftp) => new Promise((resolve, reject) => sftp.fastGet(this.remotePath(remoteRel), localPath, (err) => (err ? reject(err) : resolve()))));
  }
}

// Creates each directory in a path, ignoring those that already exist.
async function sftpMkdirp(sftp, dir) {
  if (!dir) return;
  const parts = dir.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current += (current ? '/' : '') + part;
    await new Promise((resolve) => sftp.mkdir(current, () => resolve()));
  }
}

module.exports = { ConnectorClient, CONNECTOR_BASENAME, SECRET_BASENAME };
