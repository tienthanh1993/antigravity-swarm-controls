'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

// The extension host and the native model adapter run as the same Windows user.
// DPAPI protects the shared account store without putting a decryption key beside it.
function dpapi(input, encrypt) {
  const operation = encrypt ? 'Protect' : 'Unprotect';
  const command = [
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security",
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$outputBytes=[Security.Cryptography.ProtectedData]::' + operation + '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($outputBytes))',
  ].join('; ');
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
    const parts = [];
    const failed = () => reject(new Error('Windows could not unlock the ChatGPT account store for this user.'));
    child.on('error', failed);
    child.stdin.on('error', failed);
    child.stdout.on('data', chunk => parts.push(chunk));
    child.on('close', code => code === 0 ? resolve(Buffer.from(Buffer.concat(parts).toString('ascii'), 'base64')) : failed());
    child.stdin.end(input.toString('base64'));
  });
}

class AccountVault {
  constructor(directory) {
    this.file = path.join(directory, 'chatgpt-accounts.dpapi');
    const id = createHash('sha256').update(path.resolve(this.file).toLowerCase()).digest('hex');
    this.pipe = '\\\\.\\pipe\\antigravity-siwc-' + id;
  }
  async read() {
    let encrypted;
    try { encrypted = await fs.readFile(this.file); }
    catch (error) { if (error.code === 'ENOENT') return { profiles: [] }; throw error; }
    const value = JSON.parse((await dpapi(encrypted, false)).toString('utf8'));
    if (!Array.isArray(value.profiles)) throw new Error('The protected ChatGPT account store is invalid.');
    return value;
  }
  async update(change) {
    // A named pipe is released by Windows even after the process owning it crashes.
    const deadline = Date.now() + 45000;
    const server = net.createServer(socket => socket.destroy());
    for (;;) {
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(this.pipe, resolve);
        });
        break;
      } catch (error) {
        server.removeAllListeners('listening');
        if (error.code !== 'EADDRINUSE' || Date.now() >= deadline) throw new Error('ChatGPT account storage is busy. Try again.');
        await delay(150);
      }
    }
    try {
      const state = await this.read();
      const original = JSON.stringify(state);
      const result = await change(state);
      const data = JSON.stringify(state);
      if (original !== data) {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        const temporary = this.file + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(temporary, await dpapi(Buffer.from(data), true), { flag: 'wx', mode: 0o600 });
          await fs.rename(temporary, this.file);
        } finally { await fs.rm(temporary, { force: true }); }
      }
      return result;
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
}

module.exports = { AccountVault };
