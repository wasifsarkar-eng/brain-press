// What each computer reports about itself. Nothing personal beyond what
// identifies a work machine: its name, the Windows account running the app,
// and the app version. The public IP is seen by the server from the request,
// not gathered here.
//
// `extra` carries company-owned inventory for the dashboard: which cPanel
// accounts are configured and which sites are present. Secrets are never
// included — only hosts, usernames, and paths.
const os = require('node:os');

function deviceInfo(app, extra = {}) {
  return {
    hostname: os.hostname(),
    osUser: os.userInfo().username,
    platform: `${os.type()} ${os.release()}`,
    appVersion: app.getVersion(),
    reportedAt: new Date().toISOString(),
    ...extra
  };
}

// cPanel accounts stripped to non-secret facts for the dashboard inventory.
function accountsForControl(accounts = []) {
  return accounts.map((account) => ({
    label: account.label || '',
    host: account.host || '',
    port: account.type === 'connector' ? (account.ftpPort || 21) : (account.port || 22),
    username: account.username || '',
    // For a live (connector) account, report how it transfers (sftp/ftps/ftp)
    // rather than an SSH auth type.
    authType: account.type === 'connector'
      ? `live · ${account.transfer || (account.ftpSecure === false ? 'ftp' : 'ftps')}`
      : (account.authType || 'password'),
    webRoots: Array.isArray(account.webRoots) ? account.webRoots : []
  }));
}

// Local sites stripped to where they came from, for the dashboard inventory.
function sitesForControl(sites = []) {
  return sites.map((site) => ({
    name: site.name || site.slug || '',
    running: Boolean(site.running),
    host: site.remote?.host || '',
    account: site.remote?.username || '',
    remotePath: site.remote?.path || '',
    liveUrl: site.remote?.url || ''
  }));
}

module.exports = { deviceInfo, accountsForControl, sitesForControl };
