'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { installPlugin } = require('./native-plugin.cjs');
const { importCatalog } = require('./catalog.cjs');
const { adapterDataDirectory, withSettingsLock } = require('./swarm-model-settings.cjs');
const root = path.resolve(__dirname, '..');
const adapterScript = name => pathToFileURL(path.join(root, 'adapter', 'scripts', name + '.mjs')).href;

async function startService(directory, port) {
  const { serviceCommand } = await import(adapterScript('desktop-service'));
  const result = await serviceCommand({ command: 'start', port, dataDirectory: directory, open: false });
  if (result.status !== 'running' || result.port !== port) throw new Error('The configured IDE model service is unavailable.');
  return result.status;
}
async function setup(target, catalog) {
  if (process.platform !== 'win32') throw new Error('This distribution supports Windows.');
  if (!['app','ide','both','startup'].includes(target)) throw new Error('Choose app, ide or both.');
  const directory = adapterDataDirectory();
  const { configureIde } = await import(adapterScript('ide'));
  const result = {};
  let info;
  if (target !== 'app') {
    info = configureIde({ action: 'status' });
    if (target !== 'startup') configureIde({ action: 'check' });
  }
  let desktop;
  if (target === 'app' || target === 'both') {
    desktop = await import(adapterScript('deploy'));
    await desktop.deploy({ check: true });
    // The IDE uses a different Windows process name.
    const active = execFileSync('tasklist.exe', ['/FI','IMAGENAME eq Antigravity.exe','/FO','CSV','/NH'], { encoding: 'utf8', windowsHide: true });
    if (/^"Antigravity\.exe"/im.test(active)) throw new Error('Close the standalone Antigravity app, then run setup again. The IDE can stay open.');
  }
  result.catalog = await importCatalog(directory, catalog);
  if (target !== 'startup') result.plugin = await withSettingsLock(path.join(directory, 'plugin-install'), () => installPlugin(root));
  if (target !== 'app') {
    if (!info.applied && target !== 'startup') info = configureIde({ action: 'apply' });
    if (info.applied) result.ide = await startService(directory, Number(new URL(info.managedEndpoint || info.endpoint).port));
    else result.ide = 'setup required';
  }
  if (desktop) result.app = (await desktop.deploy({})).version;
  return result;
}
if (require.main === module) {
  const [target, file, label, endpoint, format] = process.argv.slice(2);
  setup(target, file === undefined ? undefined : { file, label, endpoint, format }).then(
    result => console.log(JSON.stringify(result)),
    error => { console.error(error.stderr?.toString().trim() || error.message); process.exitCode = 1; });
}
module.exports = { setup };
