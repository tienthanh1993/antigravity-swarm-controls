'use strict';

const vscode = require('vscode');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const { nodeExecutable } = require('./native-viewer.cjs');

const run = promisify(execFile);
const command = 'localSwarmPreview.open';
const label = '$(organization) Swarm Board';
const selectChat = 'Open an existing chat in the Antigravity Agent pane, then click Swarm Board.';
const runOptions = { encoding: 'utf8', windowsHide: true, timeout: 12000, maxBuffer: 16384 };

async function selectedChat(context, marker, openingLabel) {
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const reader = path.join(__dirname, 'swarm-current-chat.ps1');
  let titleHash;
  try {
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', reader, '-OpeningLabel', openingLabel];
    if (vscode.workspace.name) args.push('-WorkspaceName', vscode.workspace.name);
    const result = await run(exe, args, runOptions);
    titleHash = result.stdout.trim();
  } catch (error) {
    if (error.code === 2) throw new Error('Could not identify the Antigravity window that opened Swarm Board. Focus that window and try again.');
    if (error.code === 3) throw new Error(selectChat);
    throw new Error('Could not read the Agent pane through Windows accessibility. Focus the chat and retry.');
  }
  if (!/^[a-f0-9]{64}$/.test(titleHash)) throw new Error(selectChat);

  let args;
  if (context.storageUri?.scheme === 'file') {
    args = [path.resolve(context.storageUri.fsPath, '..', 'state.vscdb'), titleHash];
  } else {
    await context.workspaceState.update('previewWindow', marker);
    let userDir = path.resolve(context.globalStorageUri.fsPath, '..', '..');
    if (path.basename(path.dirname(userDir)) === 'profiles') userDir = path.resolve(userDir, '..', '..');
    args = [path.join(userDir, 'workspaceStorage'), titleHash, marker];
  }
  try {
    const result = await run(nodeExecutable(), ['--no-warnings', path.join(__dirname, 'chat-id.cjs'), ...args], runOptions);
    if (result.stdout.trim()) return result.stdout.trim();
  } catch (error) {
    if (error.code !== 3) throw new Error('Could not read Antigravity’s saved chat selection. Check that Node.js 22.13 or later and the local Antigravity profile are available.');
  }
  throw new Error('Antigravity has not saved a matching selection yet. Let the existing chat load, then click Swarm Board again.');
}

function activate(context, viewer) {
  const button = vscode.window.createStatusBarItem('swarmBoard', vscode.StatusBarAlignment.Left, 1000);
  button.name = 'Swarm Board';
  button.text = label;
  button.command = command;
  button.tooltip = 'Open the Swarm UI for the current Agent chat in Jetski Preview';
  const ready = { label: 'Swarm Board, open the current chat in Jetski Preview', role: 'button' };
  button.accessibilityInformation = ready;
  button.show();

  // If another click arrives while the reader starts up, only the latest
  // command may navigate the editor. Both can share the same viewer startup.
  let request = 0;
  const marker = randomUUID();
  const open = vscode.commands.registerCommand(command, async () => {
    const current = ++request;
    const openingLabel = 'Swarm Board, opening the current chat in ' + (vscode.workspace.name || 'Jetski Preview');
    button.text = '$(loading~spin) Swarm Board';
    button.accessibilityInformation = { label: openingLabel, role: 'button' };
    try {
      const id = await selectedChat(context, marker, openingLabel);
      if (current !== request) return;
      const base = await viewer.start();
      if (current !== request) return;
      const url = new URL('/', base);
      url.searchParams.set('conversationId', id);
      url.searchParams.set('tab', 'feed');
      await vscode.commands.executeCommand('simpleBrowser.api.open', vscode.Uri.parse(url.href), {
        viewColumn: vscode.ViewColumn.Active,
      });
    } catch (error) {
      if (current === request) void vscode.window.showWarningMessage(error.message);
    } finally {
      if (current === request) {
        button.text = label;
        button.accessibilityInformation = ready;
      }
    }
  });
  context.subscriptions.push(button, open, { dispose() { ++request; } });
}

module.exports = { activate };
