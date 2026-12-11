import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { SidecarApp, Response } from 'sidecar_sdk';

const require = createRequire(import.meta.url);
const runtime = '../../runtime/';
const { createProviderSession } = require(runtime + 'extension/provider-session.cjs');
const { adapterDataDirectory, modelsIn, roles, readDefaults, saveSelection } = require(runtime + 'extension/swarm-model-settings.cjs');
const { openBrowser } = require(runtime + 'adapter/dist/browserLauncher.js');
const directory = adapterDataDirectory();
const asset = (name, fromRuntime = false) => readFileSync(new URL((fromRuntime ? runtime + 'extension/' : './') + name, import.meta.url), 'utf8');
if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) throw new Error('Open Custom Providers from the Antigravity sidecar menu.');
const app = new SidecarApp();
const replies = new AsyncLocalStorage();
const sessions = new Map();
const expires = 15 * 60 * 1000;
function prune() {
  for (const [id, session] of sessions) {
    if (Date.now() - session.used < expires) continue;
    session.editor.dispose();
    sessions.delete(id);
  }
}
setInterval(prune, 60000).unref();
app.api('/api/session', () => {
  prune();
  if (sessions.size >= 64) throw new Error('Close unused provider panels and reopen this one.');
  const id = randomBytes(24).toString('hex');
  const editor = createProviderSession({ directory, send: value => replies.getStore().push(value),
    openBrowser: async url => { await openBrowser(url); return true; } });
  sessions.set(id, { editor, used: Date.now() });
  return { id };
});
app.api('/api/provider', async ({ id, message }) => {
  const session = sessions.get(id);
  if (!session) throw new Error('The provider panel expired. Reopen Custom Providers.');
  session.used = Date.now();
  const messages = [];
  await replies.run(messages, () => session.editor.handle(message));
  return messages;
});
app.api('/api/workers', async ({ role, expected, name, effort }) => {
  if (role !== undefined) await saveSelection(directory, role, expected, name, effort);
  return { roles, models: modelsIn(directory), defaults: readDefaults(directory) };
});

// Use the same resource layout as the built-in Swarm sidecar. Antigravity
// resolves these assets and injects the authenticated sidecar bridge into its pane.
app.page('/', () => asset('provider-editor.html', true)
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'; object-src \'none\'; form-action \'none\'">')
  .replace('{{css}}', '/provider-editor.css').replace('nonce="{{nonce}}" ', '').replace('{{js}}', '/provider-editor.js')
  .replace('</head>', '<link rel="stylesheet" href="/app.css"><script src="/preload.js"></script><script defer src="/app.js"></script></head>')
  .replace('<main>', '<nav aria-label="Settings"><button id="providers-tab" aria-pressed="true">Custom Providers</button><button id="workers-tab" aria-pressed="false">Swarm Models</button></nav><main id="providers">')
  .replace('</body>', asset('workers.html') + '</body>')
  .replace('src="/provider-editor.js"', 'defer src="/provider-editor.js"'));
for (const [url, shared, type] of [
  ['provider-editor.js', true, 'application/javascript'], ['provider-editor.css', true, 'text/css'],
  ['app.js', false, 'application/javascript'], ['app.css', false, 'text/css'],
]) app.page('/' + url, () => new Response(asset(url, shared), { contentType: type }));
await app.run();
