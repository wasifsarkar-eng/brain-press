// A stand-in for a cPanel account, for integration tests on Windows: an SSH
// server (ssh2) that runs each command in Git Bash with HOME set to a temp
// folder, and a separate MariaDB playing the host's database server.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Server, utils } = require('ssh2');

const BASH_CANDIDATES = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe'
];

function findBash() {
  return BASH_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || null;
}

function toMsysPath(windowsPath) {
  const resolved = path.resolve(windowsPath);
  return `/${resolved[0].toLowerCase()}${resolved.slice(2).replace(/\\/g, '/')}`;
}

function startFakeCpanel({ homePath, username, password, toolPaths = [] }) {
  const bash = findBash();
  if (!bash) throw new Error('Git Bash is required for the fake cPanel server.');
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  const commands = [];

  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (context) => {
      if (context.username === username && context.method === 'password' && context.password === password) {
        context.accept();
      } else if (context.username === username && context.method === 'keyboard-interactive') {
        context.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (answers[0] === password) context.accept();
          else context.reject();
        });
      } else {
        context.reject(['password', 'keyboard-interactive']);
      }
    });
    client.on('ready', () => {
      client.on('session', (acceptSession) => {
        const session = acceptSession();
        session.on('exec', (accept, _reject, info) => {
          const stream = accept();
          commands.push(info.command);
          const child = spawn(bash, ['-c', info.command], {
            cwd: homePath,
            windowsHide: true,
            env: {
              ...process.env,
              HOME: toMsysPath(homePath),
              PATH: [...toolPaths, process.env.PATH || ''].join(path.delimiter),
              MSYS_NO_PATHCONV: '1',
              MSYS2_ARG_CONV_EXCL: '*'
            }
          });
          stream.pipe(child.stdin);
          child.stdin.on('error', () => {});
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.once('close', (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
        });
      });
    });
    client.on('error', () => {});
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        commands,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}

// A stand-in for cPanel's `uapi` command: the Mysql and DomainInfo calls
// Brain Press makes when publishing, run against the test host database.
function writeFakeUapi(directory, { port, rootPassword, prefix = 'account_', domain = 'example.test' }) {
  fs.mkdirSync(directory, { recursive: true });
  const script = `#!/bin/bash
mod="$2"; fn="$3"; shift 3
declare -A A
for kv in "$@"; do v="\${kv#*=}"; A["\${kv%%=*}"]=$(printf '%b' "\${v//%/\\\\x}"); done
sql() { mariadb --no-defaults -uroot -p${rootPassword} -h127.0.0.1 -P${port} -e "$1" >/dev/null 2>&1; }
ok() { printf '{"result":{"status":1,"errors":null,"data":%s}}\\n' "\${1:-null}"; }
err() { printf '{"result":{"status":0,"errors":["%s"],"data":null}}\\n' "$1"; }
case "$mod $fn" in
  "Mysql get_restrictions") ok '{"prefix":"${prefix}","max_database_name_length":64,"max_username_length":32}' ;;
  "Mysql create_database") sql "CREATE DATABASE \\\`\${A[name]}\\\`" && ok || err "The database already exists." ;;
  "Mysql create_user") sql "CREATE USER '\${A[name]}'@'%' IDENTIFIED BY '\${A[password]}'" && ok || err "The user already exists." ;;
  "Mysql set_privileges_on_database") sql "GRANT \${A[privileges]} ON \\\`\${A[database]}\\\`.* TO '\${A[user]}'@'%'" && ok || err "Could not grant." ;;
  "Mysql delete_user") sql "DROP USER '\${A[name]}'@'%'"; ok ;;
  "Mysql delete_database") sql "DROP DATABASE \\\`\${A[name]}\\\`"; ok ;;
  "DomainInfo domains_data") ok "{\\"main_domain\\":{\\"domain\\":\\"${domain}\\",\\"documentroot\\":\\"$HOME/public_html\\"},\\"addon_domains\\":[],\\"sub_domains\\":[]}" ;;
  *) err "Unknown function $mod::$fn" ;;
esac
`;
  fs.writeFileSync(path.join(directory, 'uapi'), script.replace(/\r\n/g, '\n'));
  return directory;
}

module.exports = { findBash, startFakeCpanel, toMsysPath, writeFakeUapi };
