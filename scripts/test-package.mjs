import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const zip = path.join(root, 'outputs', pkg.name + '-' + pkg.version + '.vsix');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-vsix-test-'));
const extracted = path.join(temp, 'extension');
const fixture = path.join(temp, 'profile');
const env = { ...process.env, LOCALAPPDATA: fixture, USERPROFILE: fixture, HOME: fixture, NODE_PATH: '' };
const service = path.join(extracted, 'adapter/scripts/desktop-service.mjs');
const data = path.join(fixture, 'AntigravityAddModel');
let port;
try {
  await run('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:SWARM_TEST_VSIX,$env:SWARM_TEST_EXTRACT)'],
    { env: { ...env, SWARM_TEST_VSIX: zip, SWARM_TEST_EXTRACT: temp }, windowsHide: true });
  for (const file of fs.readdirSync(extracted, { recursive: true })) {
    assert.doesNotMatch(file, /(?:^|[\\/])(?:\.env(?:\..*)?|\.git|work|outputs|\.ide-proxy|custom_models\.json|agent-models\.json|\.model-credentials-key|transcript\.jsonl)$|\.(?:dpapi|pem|log|db)$/i);
  }
  const manifests = fs.readdirSync(path.join(extracted, 'extension'), { recursive: true })
    .filter(file => file.endsWith('.json')).map(file => file.split(path.sep).join('/')).sort();
  assert.deepEqual(manifests, ['swarm-chat-actions/hooks.json', 'swarm-chat-actions/plugin.json',
    'swarm-chat-actions/sidecars/model_controls/sidecar.json']);
  const app = createRequire(path.join(extracted, 'package.json'));
  const { REQUIRED_BUILD_FILES } = await import(pathToFileURL(path.join(extracted, 'adapter/scripts/deploy.mjs')));
  for (const file of REQUIRED_BUILD_FILES) assert.ok(fs.existsSync(path.join(extracted, 'adapter/dist', file)), file);
  const accounts = app('./extension/chatgpt-account.cjs');
  assert.equal(typeof accounts.ChatGPTAccounts, 'function');
  assert.equal(typeof app('./adapter/chatgpt-request.cjs').prepare, 'function');
  const stage = path.join(temp, 'swarm-chat-actions');
  app('./extension/native-plugin.cjs').assemblePlugin(extracted, stage);
  const localSDK = path.join(os.homedir(), '.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js');
  async function verifyViews(ids) {
    const options = { cwd: temp, env, windowsHide: true };
    await run(process.execPath, [path.join(root, 'test/packaged-ui.cjs'), extracted, ...ids], options);
    if (fs.existsSync(localSDK))
      await run(process.execPath, [path.join(root, 'test/packaged-sidecar.mjs'), stage, localSDK, ...ids], options);
  }
  const { importCatalog } = app('./extension/catalog.cjs');
  const saved = path.join(data, 'custom_models.json');
  const file = path.join(temp, 'local-catalog.json');
  const source = { file, label: 'Test connection', endpoint: 'https://models.example.invalid/v1/responses' };
  assert.deepEqual(await importCatalog(data), { added: 0 });
  await assert.rejects(importCatalog(data, source), { code: 'ENOENT' });
  await verifyViews([]);
  assert.equal(fs.existsSync(saved), false);
  const ids = ['text/', 'vision/'].map(prefix => prefix + randomUUID());
  fs.writeFileSync(file, JSON.stringify({ models: ids.map((slug, i) => ({
    slug, context_window: 16000, max_output_tokens: 2000,
    input_modalities: i ? ['text', 'image'] : ['text'],
    default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'xhigh' }],
  })) }));
  assert.deepEqual(await importCatalog(data, source), { available: ids.length, added: ids.length });
  const imported = fs.readFileSync(saved);
  assert.deepEqual(await importCatalog(data, source), { available: ids.length, added: 0 });
  await importCatalog(data);
  assert.deepEqual(fs.readFileSync(saved), imported);
  await verifyViews(ids);
  if (!fs.existsSync(localSDK)) {
    await run(process.execPath, ['--check', path.join(stage, 'sidecars/model_controls/main.mjs')]);
    const bundled = createRequire(path.join(stage, 'runtime/extension/provider-session.cjs'));
    assert.equal(typeof bundled('./provider-session.cjs').createProviderSession, 'function');
    console.log('Verified the packaged sidecar layout. The native Antigravity SDK is absent on this runner.');
  }
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const options = ['--port', String(port), '--data-dir', data];
  await run(process.execPath, [service,'start', ...options], { env, windowsHide: true });
  const { stdout } = await run(process.execPath, [service,'status', ...options], { env, windowsHide: true });
  assert.equal(JSON.parse(stdout).status, 'running');
  const status = await fetch('http://127.0.0.1:' + port + '/_addon/');
  assert.equal(status.status, 200);
  assert.match(await status.text(), /Model Manager/);
  console.log('Packaged clean profile, explicit catalog import, provider UI, account transport and local service passed.');
} finally {
  if (port) await run(process.execPath, [service,'stop','--port',String(port),'--data-dir',data], { env, windowsHide: true });
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}
