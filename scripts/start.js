const { spawn } = require('node:child_process');
const path = require('node:path');
const electronPath = require('electron');

// Terminals inside Electron-based editors (such as VS Code) export
// ELECTRON_RUN_AS_NODE, which would run Brain Press as plain Node instead of the app.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.resolve(__dirname, '..'), ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
  windowsHide: false
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
