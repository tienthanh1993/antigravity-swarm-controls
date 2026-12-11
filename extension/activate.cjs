'use strict';
const vscode = require('vscode');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { NativeViewer, nodeExecutable } = require('./native-viewer.cjs');
const run = promisify(execFile);

function activate(context) {
  const viewer = new NativeViewer();
  require('./swarm-preview.cjs').activate(context, viewer);
  require('./swarm-controls.cjs').activate(context, viewer);
  const setup = async target => {
    try {
      const { stdout } = await run(nodeExecutable(), [path.join(__dirname, 'setup.cjs'), target], { timeout: 300000, windowsHide: true });
      return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    } catch (error) { throw new Error(error.stderr?.trim() || 'Native setup could not finish.'); }
  };
  const command = 'localSwarmControls.setup';
  context.subscriptions.push(viewer, vscode.commands.registerCommand(command, async () => {
    const target = await vscode.window.showQuickPick([
      { label: 'Antigravity app and IDE', value: 'both' }, { label: 'Antigravity app', value: 'app' }, { label: 'Antigravity IDE', value: 'ide' },
    ], { title: 'Set up Antigravity Swarm Controls' });
    if (!target) return;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Setting up Swarm Controls' }, () => setup(target.value));
      void vscode.window.showInformationMessage('Swarm Controls is ready. Open a new chat after restarting the configured host.');
    } catch (error) { void vscode.window.showErrorMessage(error.message); }
  }));
  if (!vscode.workspace.isTrusted || process.platform !== 'win32') return;
  void setup('startup').then(async status => {
    if (status.ide === 'setup required') {
      if (await vscode.window.showInformationMessage('Connect Swarm Controls to Antigravity?', 'Set up') === 'Set up')
        await vscode.commands.executeCommand(command);
    }
  }).catch(error => vscode.window.showWarningMessage(error.message));
}
module.exports = { activate };
