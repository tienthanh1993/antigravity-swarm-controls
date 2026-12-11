'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const vscode = require('vscode');
const { adapterDataDirectory } = require('./swarm-model-settings.cjs');
const { createProviderSession } = require('./provider-session.cjs');

function openProviderEditor(context) {
  const html = fs.readFileSync(path.join(__dirname, 'provider-editor.html'), 'utf8');
  const panel = vscode.window.createWebviewPanel('localSwarmControls.providers', 'Custom Providers', vscode.ViewColumn.Active, {
    enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [context.extensionUri],
  });
  const webview = panel.webview;
  const session = createProviderSession({
    directory: adapterDataDirectory(),
    send: message => webview.postMessage(message),
    openBrowser: url => vscode.env.openExternal(vscode.Uri.parse(url)),
    nativeAction: async signin => {
      const command = signin ? 'antigravity.signIn' : 'antigravity.dynamic.toggleModelSelector';
      if (!(await vscode.commands.getCommands(true)).includes(command)) throw new Error('This Antigravity build does not expose the requested command.');
      await vscode.commands.executeCommand(command);
    },
  });
  const listener = webview.onDidReceiveMessage(session.handle);
  panel.onDidDispose(() => { listener.dispose(); session.dispose(); });
  const resource = name => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'extension', name)).toString();
  webview.html = html.replace('{{source}}', webview.cspSource).replaceAll('{{nonce}}', randomBytes(18).toString('base64'))
    .replace('{{css}}', resource('provider-editor.css')).replace('{{js}}', resource('provider-editor.js'));
  return panel;
}

module.exports = { openProviderEditor };
