'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const name = 'swarm-chat-actions';
const mark = 'swarm-controls-files.json';
const legacy = {
  'board-id.cjs': '60743c4446d9980b4f151eefe6b46542b7e4d966a2b85d259626108f38338261',
  'chat-actions.cjs': '0151b17bbe3f76a0d102f5e4896e22c1f699916c9cbc5bb17719a940476d8b16',
  'hooks.json': 'e911a069a0b1b90caf3f093c9cd79e4a03c3f9b47919b2bf5a1fadc3c6a47c88',
  'plugin.json': '6fb1cd21547308c2453fca652c3a5c09e893e57bf618b25552a57f6cc359dc1c',
};
function inventory(root) {
  const files = {};
  for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
    const stat = fs.lstatSync(path.join(root, file));
    if (stat.isSymbolicLink()) throw new Error('The installed plugin contains a linked file: ' + file);
    if (!stat.isFile() || file === mark) continue;
    files[file.split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex');
  }
  return files;
}
const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key]);
function registerComponents(config) {
  const manifest = path.join(config, 'import_manifest.json');
  const read = () => fs.existsSync(manifest) ? fs.readFileSync(manifest, 'utf8') : undefined;
  const before = read();
  const value = before === undefined ? { imports: [] } : JSON.parse(before.replace(/^\uFEFF/, ''));
  if (!Array.isArray(value.imports)) throw new Error('Unrecognized Antigravity plugin registry.');
  let entry = value.imports.find(item => item.name === name);
  if (entry && entry.source !== 'antigravity') throw new Error('Another source already owns the Swarm plugin name.');
  if (!entry) {
    entry = { name, source: 'antigravity', importedAt: new Date().toISOString(), components: [] };
    value.imports.push(entry);
  }
  const components = new Set(entry.components || []);
  if (components.has('hooks') && components.has('sidecars')) return;
  entry.components = [...new Set([...components, 'hooks', 'sidecars'])];
  const tmp = manifest + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (before !== read()) throw new Error('The plugin registry changed during setup. Retry setup.');
    fs.renameSync(tmp, manifest);
  } finally { fs.rmSync(tmp, { force: true }); }
}
function assemblePlugin(root, stage) {
  fs.cpSync(path.join(root, 'extension', name), stage, { recursive: true });
  const runtime = path.join(stage, 'runtime');
  function copy(from, to = from, filter) {
    fs.cpSync(path.join(root, from), path.join(runtime, to), { recursive: true, filter });
  }
  for (const file of ['provider-editor.html', 'provider-editor.css', 'provider-editor.js', 'provider-session.cjs', 'chatgpt-account.cjs',
    'provider-settings.cjs', 'provider-services.cjs', 'provider-oauth.cjs', 'swarm-model-settings.cjs']) copy('extension/' + file);
  copy('adapter/chatgpt-request.cjs');
  copy('adapter/dist', 'adapter/dist', filename => fs.statSync(filename).isDirectory() || filename.endsWith('.js'));
  copy('node_modules/electron-log');
  const files = inventory(stage);
  fs.writeFileSync(path.join(stage, mark), JSON.stringify(files));
  return files;
}
function installPlugin(root, profile = os.homedir()) {
  const config = path.join(profile, '.gemini', 'config');
  const target = path.join(config, 'plugins', name);
  const bundledCLI = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
  const cli = fs.existsSync(bundledCLI) ? bundledCLI : 'agy.exe';
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(config, '.swarm-stage-'));
  const stage = path.join(work, name);
  const backup = path.join(config, '.swarm-controls-backup-' + randomUUID());
  let moved = false;
  try {
    const desired = assemblePlugin(root, stage);
    if (fs.existsSync(target)) {
      if (fs.lstatSync(target).isSymbolicLink()) throw new Error('The native plugin directory is a link. Check its installation.');
      const actual = inventory(target);
      if (same(actual, desired)) { registerComponents(config); return 'current'; }
      const marker = path.join(target, mark);
      const expected = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, 'utf8')) : legacy;
      if (!same(actual, expected)) throw new Error('The installed swarm-chat-actions plugin contains local changes. Preserve those changes before upgrading.');
    }
    const run = args => execFileSync(cli, ['plugin', ...args], { encoding: 'utf8', windowsHide: true, timeout: 45000, stdio: ['ignore','pipe','pipe'] });
    run(['validate', stage, '--json']);
    if (fs.existsSync(target)) { fs.renameSync(target, backup); moved = true; }
    try {
      // Install the validated tree with a same-volume rename. The Windows CLI
      // can fail while replacing an existing directory or omit plugin runtime assets.
      fs.renameSync(stage, target);
      if (!same(inventory(target), desired)) throw new Error('The installed sidecar or hook is incomplete.');
      registerComponents(config);
    } catch (error) {
      if (!fs.existsSync(stage) && fs.existsSync(target)) fs.renameSync(target, stage);
      if (moved) fs.renameSync(backup, target);
      throw error;
    }
    if (moved) fs.rmSync(backup, { recursive: true, force: true });
    return 'installed';
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
module.exports = { assemblePlugin, installPlugin };
