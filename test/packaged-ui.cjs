'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const root = process.argv[2];
const handlers = new Map(), messages = [];
let uriHandler, listener;
const disposable = { dispose() {} };
const webview = {
  cspSource: 'vscode-webview:', asWebviewUri: value => value,
  postMessage: async message => messages.push(message),
  onDidReceiveMessage(fn) { listener = fn; return disposable; },
};
const vscode = {
  StatusBarAlignment: { Left: 1 }, ViewColumn: { Active: 1 }, workspace: { isTrusted: false },
  env: { uriScheme: 'antigravity-ide' }, Uri: { joinPath: path.join },
  window: {
    createStatusBarItem: () => ({ show() {}, ...disposable }),
    registerUriHandler(value) { uriHandler = value; return disposable; },
    createWebviewPanel: () => ({ webview, onDidDispose() {}, reveal() {}, ...disposable }),
    showErrorMessage: message => { throw new Error(message); },
  },
  commands: { registerCommand(name, fn) { handlers.set(name, fn); return disposable; } },
};
const load = Module._load;
Module._load = function(id, ...args) { return id === 'vscode' ? vscode : load.call(this, id, ...args); };
(async () => {
  const manifest = require(path.join(root, 'package.json'));
  const id = manifest.publisher + '.' + manifest.name;
  const context = { extensionUri: root, extension: { id }, subscriptions: [] };
  require(path.join(root, manifest.main)).activate(context);
  for (const cmd of manifest.contributes.commands) assert.ok(handlers.has(cmd.command), cmd.command);
  assert.ok(!manifest.extensionDependencies?.length);
  await uriHandler.handleUri({ scheme: 'antigravity-ide', authority: id, path: '/providers' });
  assert.match(webview.html, /Custom Providers/);
  assert.doesNotMatch(webview.html, /\{\{/);
  for (const [, asset] of webview.html.matchAll(/(?:src|href)="([^"]+\.(?:css|js))"/g)) assert.ok(fs.existsSync(asset), asset);
  await listener({ type: 'ready' });
  const catalog = messages.at(-1).view;
  assert.deepEqual(catalog.services.map(s => s.id), ['anthropic','openai','google','deepseek']);
  assert.deepEqual(catalog.groups.flatMap(group => group.models.map(model => model.id)), process.argv.slice(3));
  for (const obj of context.subscriptions) obj.dispose();
})().catch(error => { console.error(error.message); process.exitCode = 1; });
