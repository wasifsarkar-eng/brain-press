// What each computer reports about itself. Nothing personal beyond what
// identifies a work machine: its name, the Windows account running the app,
// and the app version. The public IP is seen by the server from the request,
// not gathered here.
const os = require('node:os');

function deviceInfo(app) {
  return {
    hostname: os.hostname(),
    osUser: os.userInfo().username,
    platform: `${os.type()} ${os.release()}`,
    appVersion: app.getVersion(),
    reportedAt: new Date().toISOString()
  };
}

module.exports = { deviceInfo };
