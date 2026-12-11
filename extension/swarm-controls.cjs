'use strict';

const vscode = require('vscode');
const { chatId } = require('./board-id.cjs');
const { adapterDataDirectory, roles, modelsIn, readDefaults, describeSelection, saveSelection } = require('./swarm-model-settings.cjs');

const settingsCommand = 'localSwarmControls.configureModels';
const newWorkersCommand = 'localSwarmControls.configureNewWorkers';
const providersCommand = 'localSwarmControls.configureProviders';
const boardCommand = 'localSwarmControls.openBoardById';
const effortLabel = level => level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1);

async function configureModels(newWorkersOnly = false) {
  const directory = adapterDataDirectory();
  const models = modelsIn(directory);
  const defaults = readDefaults(directory);
  const role = newWorkersOnly ? { key: 'swarm', label: roles.swarm } : await vscode.window.showQuickPick(
    Object.entries(roles).map(([key, label]) => ({ key, label, description: describeSelection(models, defaults[key]) })),
    { title: 'Swarm Models', placeHolder: 'Choose a role to configure for future workers', matchOnDescription: true },
  );
  if (!role) return;
  const expected = defaults[role.key];
  const choice = await vscode.window.showQuickPick([
    ...models.map(model => ({ label: model.label, description: model.upstream, model })),
    { label: 'Inherit from parent', description: 'Use the calling agent’s model and effort' },
  ], { title: role.label + ' — Model', placeHolder: 'Current selection: ' + describeSelection(models, expected), matchOnDescription: true });
  if (!choice) return;

  const model = choice.model;
  let effort = model?.effort;
  if (model?.levels.length) {
    const pick = await vscode.window.showQuickPick(
      model.levels.map(level => ({ level, label: effortLabel(level), description: level === model.effort ? 'Model default' : undefined })),
      { title: model.label + ' — Thinking effort', placeHolder: 'Choose the effort for future workers' },
    );
    if (!pick) return;
    effort = pick.level;
  }
  const selector = await saveSelection(directory, role.key, expected, model?.name, effort);
  void vscode.window.showInformationMessage(role.label + ' · ' + describeSelection(models, selector));
}

function activate(context, viewer) {
  const button = vscode.window.createStatusBarItem('swarmModels', vscode.StatusBarAlignment.Left, 999);
  button.name = 'Swarm Models';
  button.text = '$(settings-gear) Swarm Models';
  button.command = settingsCommand;
  button.tooltip = 'Configure the model and thinking effort for future Swarm, browser and delegated workers';
  button.accessibilityInformation = { label: 'Swarm Models, configure worker model and thinking effort', role: 'button' };
  button.show();
  const providersButton = vscode.window.createStatusBarItem('customProviders', vscode.StatusBarAlignment.Left, 998);
  providersButton.name = 'Custom Providers';
  providersButton.text = '$(plug) Custom Providers';
  providersButton.command = providersCommand;
  providersButton.tooltip = 'Configure provider endpoints, API keys and models';
  providersButton.show();
  let providersPanel;

  function openProviders() {
    if (providersPanel) return providersPanel.reveal();
    const { openProviderEditor } = require('./provider-editor.cjs');
    providersPanel = openProviderEditor(context);
    providersPanel.onDidDispose(() => { providersPanel = undefined; });
  }

  async function openBoard(id) {
    const url = new URL('/', await viewer.start());
    url.searchParams.set('conversationId', id);
    url.searchParams.set('tab', 'feed');
    await vscode.commands.executeCommand('simpleBrowser.api.open', vscode.Uri.parse(url.href), { viewColumn: vscode.ViewColumn.Active });
    await context.workspaceState.update('lastBoardId', id);
  }
  async function askForBoard() {
    const typed = await vscode.window.showInputBox({
      title: 'Open Swarm Board by Chat ID',
      prompt: 'Open this chat’s board in Jetski Preview',
      placeHolder: 'Chat ID',
      value: context.workspaceState.get('lastBoardId', ''),
      validateInput: value => chatId(value.trim()) ? undefined : 'Enter a valid Antigravity chat ID.',
    });
    if (typed === undefined) return;
    const id = chatId(typed.trim());
    if (!id) throw new Error('Enter a valid Antigravity chat ID.');
    return openBoard(id);
  }
  function handleUri(uri) {
    if (uri.scheme !== vscode.env.uriScheme || uri.authority !== context.extension.id || uri.query || uri.fragment) return;
    if (uri.path === '/new-workers') return configureModels(true);
    if (uri.path === '/providers') return openProviders();
    if (uri.path.startsWith('/board/')) {
      const id = chatId(uri.path.slice('/board/'.length));
      if (id) return openBoard(id);
    }
  }
  function register(id, handler) {
    return vscode.commands.registerCommand(id, async () => {
      try { await handler(); }
      catch (error) { void vscode.window.showErrorMessage(error.message || 'The Swarm command could not finish.'); }
    });
  }
  context.subscriptions.push(button, providersButton, register(providersCommand, openProviders), register(settingsCommand, () => configureModels()),
    register(newWorkersCommand, () => configureModels(true)), register(boardCommand, askForBoard),
    vscode.window.registerUriHandler({ async handleUri(uri) {
      try { await handleUri(uri); }
      catch (error) { void vscode.window.showErrorMessage(error.message || 'Could not open the Swarm action.'); }
    } }),
    { dispose() { providersPanel?.dispose(); } });
}

module.exports = { activate };
