'use strict';

const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');

function nodeExecutable() {
  const directories = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs'),
    ...(process.env.PATH || '').split(path.delimiter),
  ];
  for (const directory of directories.filter(path.isAbsolute)) {
    const exe = path.join(directory, 'node.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error('Install Node.js to start the bundled Antigravity Swarm viewer.');
}

function viewerEnvironment(dataDir) {
  const env = {};
  for (const key of ['SystemRoot', 'USERPROFILE', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // The standalone viewer reads the board on disk. Each page supplies its own
  // conversation ID. SDK service fields are private to this viewer process.
  return Object.assign(env, {
    ANTIGRAVITY_SIDECAR_APP_DATA_DIR: dataDir,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(dataDir, 'sidecar_data', 'swarm', 'swarm_board', 'data'),
    ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
    ANTIGRAVITY_CSRF_TOKEN: randomBytes(32).toString('hex'),
    ANTIGRAVITY_SIDECAR_UI_TOKEN: randomBytes(32).toString('hex'),
  });
}

class NativeViewer {
  start() {
    if (this.running) return this.running.ready;
    const dataDir = path.join(homedir(), '.gemini', 'antigravity');
    const boardDir = path.join(dataDir, 'builtin', 'plugins', 'swarm', 'sidecars', 'swarm_board');
    const loader = path.join(dataDir, 'lib', 'node_modules', 'sidecar_sdk', 'register_loader.js');
    if (!existsSync(path.join(boardDir, 'main.mjs')) || !existsSync(loader)) {
      throw new Error('The bundled Swarm viewer is missing. Check the Swarm plugin in Antigravity.');
    }

    const child = fork(path.join(__dirname, 'viewer-host.cjs'), [], {
      cwd: boardDir,
      execPath: nodeExecutable(),
      execArgv: ['--import', pathToFileURL(loader).href],
      env: viewerEnvironment(dataDir),
      stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      windowsHide: true,
    });
    const ready = new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('The Swarm viewer took too long to start. Click Swarm Board to retry.'));
      }, 15000);
      lines.on('line', (line) => {
        const match = /^\[sidecar\] listening on 127\.0\.0\.1:(\d{1,5})$/.exec(line);
        if (!match) return;
        const port = Number(match[1]);
        if (port < 1 || port > 65535) return;
        clearTimeout(timer);
        resolve('http://127.0.0.1:' + port);
      });
      const stopped = () => {
        clearTimeout(timer);
        if (this.running?.child === child) this.running = undefined;
        reject(new Error('The Swarm viewer could not start. Check the bundled Swarm plugin and Node.js.'));
      };
      child.once('error', stopped);
      child.once('exit', stopped);
    });
    this.running = { child, ready };
    return ready;
  }

  dispose() {
    this.running?.child.kill();
    this.running = undefined;
  }
}

module.exports = { NativeViewer, nodeExecutable };
