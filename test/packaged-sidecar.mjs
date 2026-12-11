import assert from 'node:assert/strict';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
const [, , plugin, loader, ...ids] = process.argv;
const token = randomBytes(24).toString('hex');
const cwd = path.join(plugin, 'sidecars/model_controls');
const child = spawn(process.execPath, ['--import', pathToFileURL(loader).href, 'main.mjs'], {
  cwd, stdio: ['ignore','pipe','pipe'], windowsHide: true,
  env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1', ANTIGRAVITY_CSRF_TOKEN: token,
    ANTIGRAVITY_SIDECAR_UI_TOKEN: token, ANTIGRAVITY_SIDECAR_WEB_PORT: '0' },
});
let errors = '';
child.stderr.on('data', data => { errors += data; });
const exit = new Promise(done => child.once('exit', done));
const timer = setTimeout(() => child.kill(), 20000);
try {
  let base;
  for await (const line of createInterface({ input: child.stdout })) {
    const found = line.match(/listening on (127\.0\.0\.1:\d+)/);
    if (found) { base = 'http://' + found[1]; break; }
  }
  assert.ok(base, errors);
  const page = await (await fetch(base)).text();
  assert.match(page, /Custom Providers/); assert.match(page, /Swarm Models/); assert.doesNotMatch(page, /\{\{/);
  for (const file of ['/preload.js','/app.js','/app.css','/provider-editor.js','/provider-editor.css']) assert.equal((await fetch(base + file)).status, 200);
  const call = async (route, data, authorized = true) => fetch(base + '/api/' + route, {
    method: 'POST', headers: { ...(authorized && { 'x-sidecar-token': token }), 'Content-Type':'application/json' }, body: JSON.stringify(data),
  });
  assert.equal((await call('session', {}, false)).status, 401);
  const { id } = await (await call('session', {})).json();
  const [{ view }] = await (await call('provider', { id, message: { type: 'ready' } })).json();
  assert.deepEqual(view.groups.flatMap(group => group.models.map(model => model.id)), ids);
  const worker = await (await call('workers', {})).json();
  assert.deepEqual(worker.models.map(model => model.upstream), ids);
  if (ids.length) {
    const [model] = worker.models;
    assert.ok(model.levels.includes('xhigh'));
    const saved = await (await call('workers', { role: 'swarm', name: model.name, effort: 'xhigh' })).json();
    assert.equal(saved.defaults.swarm, model.name + '@xhigh');
    const reread = await (await call('workers', {})).json();
    assert.equal(reread.defaults.swarm, saved.defaults.swarm);
  } else assert.equal(worker.defaults.swarm, undefined);
} finally { clearTimeout(timer); child.kill(); await exit; }
