'use strict';

const bridge = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : window.swarmProviderBridge;
const byId = id => document.getElementById(id);
const plural = (number, noun) => number + ' ' + noun + (number === 1 ? '' : 's');
const option = (value, label) => new Option(label, value);
let catalog;
let mode = 'edit';
let selectedId;
let busy = false;
let fetched;
let service;
let access = 'api';
let needsLogin = false;
let planId;
const planProfile = () => catalog?.profiles?.find(profile => profile.id === planId);

function notice(text = '', error = false) {
  const node = byId('notice');
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
  if (error) node.scrollIntoView({ block: 'nearest' });
}

function setBusy(value) {
  busy = value;
  byId('fields').disabled = value;
  byId('add').disabled = value || !catalog;
  byId('connections').disabled = value || !catalog?.groups.length;
  byId('refresh').disabled = value;
  for (const button of byId('quick').children) button.disabled = value;
}

function selectedLevels() {
  return [...byId('levels').querySelectorAll('input:checked')].map(input => input.value);
}
function renderDefaultEffort() {
  const levels = selectedLevels();
  const select = byId('defaultEffort');
  const old = select.value;
  select.replaceChildren(...levels.map(level => option(level, level)));
  if (levels.includes(old)) select.value = old;
  byId('defaultRow').hidden = !levels.length;
}
function renderEfforts(previous = selectedLevels()) {
  const allowed = byId('format').value === 'google' ? ['minimal', 'low', 'medium', 'high'] : catalog.efforts;
  byId('levels').replaceChildren(...allowed.map(value => {
    const label = document.createElement('label');
    label.className = 'check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = value;
    input.checked = previous.includes(value);
    label.append(input, document.createTextNode(value));
    return label;
  }));
  renderDefaultEffort();
}

function showForm(nextMode, id) {
  if (service && !busy) bridge.postMessage({ type: 'forget' });
  service = undefined;
  access = 'api';
  needsLogin = false;
  byId('stopLogin').hidden = byId('accessRow').hidden = byId('keys').hidden = true;
  byId('keyRow').hidden = false;
  for (const id of ['chatgptAccount', 'planProfileRow', 'planUsage', 'planReconnect', 'planLogout']) byId(id).hidden = true;
  byId('nativePicker').hidden = byId('googleAccount').hidden = byId('preview').hidden = true;
  byId('fetch').textContent = 'Fetch models';
  for (const button of byId('quick').children) button.setAttribute('aria-pressed', 'false');
  mode = nextMode;
  const group = catalog.groups.find(item => item.id === id);
  selectedId = group?.id || selectedId;
  const editing = mode === 'edit';
  const creating = mode === 'create';
  const appending = mode === 'append';
  byId('connections').value = creating ? '' : id;
  byId('editor').hidden = false;
  byId('editor').reset();
  byId('inventory').open = false;
  byId('parameters').open = false;
  byId('nameRow').hidden = !creating;
  byId('label').required = creating;
  byId('label').value = '';
  byId('newModels').hidden = editing;
  fetched = undefined;
  byId('filterRow').hidden = true;
  byId('limitNote').hidden = true;
  byId('connectionDetails').open = true;
  byId('connectionDetails').hidden = appending;
  byId('connectionSummary').hidden = true;
  byId('filter').value = '';
  byId('idsHelp').textContent = 'Leave empty to import the service’s catalog, or enter one model ID per line.';
  byId('modelIds').value = '';
  byId('protocolRow').hidden = byId('endpointRow').hidden = appending;
  byId('preset').replaceChildren(...catalog.presets.map(p => option(p.id, p.label)));
  if (group && !catalog.presets.some(p => p.id === group.provider)) byId('preset').add(option(group.provider, group.provider));
  byId('preset').value = group?.preset || 'custom';
  byId('format').replaceChildren(...Object.entries(catalog.formats).map(([value, label]) => option(value, label)));
  byId('format').value = group?.format || 'openai';
  byId('endpoint').value = group?.endpoint || '';
  byId('endpoint').required = !appending;
  byId('hiddenParams').hidden = !group?.hiddenParams;
  byId('key').value = '';
  byId('key').disabled = false;
  byId('key').placeholder = editing && group.hasKey ? 'Leave blank to keep each saved key' : 'Optional for a keyless endpoint';
  byId('key').required = false;
  if (appending && group.hasKey) byId('key').placeholder = 'Leave blank to reuse this connection’s key';
  byId('clearRow').hidden = !editing || !group.hasKey;
  byId('clear').checked = false;
  renderEfforts([]);
  byId('inventory').hidden = !editing;
  if (editing) {
    byId('inventoryTitle').textContent = plural(group.models.length, 'configured model');
    byId('models').replaceChildren(...group.models.map(model => {
      const li = document.createElement('li');
      li.textContent = model.id;
      li.title = model.label;
      return li;
    }));
  }
  byId('title').textContent = editing ? group.label : appending ? 'Add models to ' + group.label : 'Add provider';
  byId('scope').textContent = editing ? 'Connection changes apply to ' + plural(group.models.length, 'model') + '.'
    : appending ? group.endpoint : 'Choose a protocol and enter the models to show in the picker.';
  setSaveLabel();
  byId('fetch').hidden = false;
  byId('parameters').hidden = false;
  if (editing && group.access === 'account') {
    byId('connectionDetails').hidden = true;
    byId('scope').textContent = 'Connected through OpenRouter · ' + plural(group.models.length, 'model');
  }
  byId('cancel').hidden = editing || !catalog.groups.length;
  notice();
}

function setSaveLabel() {
  const count = byId('modelIds').value.split(/\r?\n/).filter(id => id.trim()).length;
  byId('save').textContent = mode === 'edit' ? 'Save changes' : count ? 'Add ' + plural(count, 'model') : 'Connect and add models';
  if (needsLogin) byId('save').textContent = 'Sign in with OpenRouter';
  if (access === 'googleAccount') byId('save').textContent = 'Sign in with Google';
  if (access === 'chatgptAccount') byId('save').textContent = planProfile()?.sharing ? 'Sync account models' : 'Continue with ChatGPT';
  byId('save').disabled = mode !== 'edit' && !!fetched && !count;
  const adjusted = new Set(fetched?.adjusted || []);
  const constrained = byId('modelIds').value.split(/\r?\n/).filter(id => adjusted.has(id.trim())).length;
  byId('limitNote').hidden = !constrained;
  if (constrained) byId('limitNote').textContent = 'For ' + plural(constrained, 'model') + ', the adapter reserves one input token because the advertised output reaches the context limit.';
}
function invalidateResults() {
  if (fetched) {
    fetched = undefined;
    byId('filterRow').hidden = true;
    byId('filter').value = byId('modelIds').value = '';
    byId('idsHelp').textContent = 'Fetch the catalog again, or enter one model ID per line.';
    notice();
    if (service && access === 'api') {
      byId('newModels').hidden = true;
      byId('preview').hidden = false;
    }
  }
  setSaveLabel();
}
function applyFilter() {
  const query = byId('filter').value.trim().toLowerCase();
  const ids = fetched.ids.filter(id => id.toLowerCase().includes(query));
  byId('modelIds').value = ids.join('\n');
  byId('idsHelp').textContent = plural(ids.length, 'model') + ' selected. Edit this list to add a subset.';
  setSaveLabel();
}
function chooseService(id, method = id === 'openai' ? 'chatgptAccount' : 'api', requestedProfile) {
  if (busy) return;
  const choice = catalog.services.find(item => item.id === id);
  const plan = method === 'chatgptAccount';
  if (plan) planId = requestedProfile ?? planId ?? catalog.profiles?.find(p => p.sharing)?.id ?? catalog.profiles?.[0]?.id ?? '';
  const existing = catalog.groups.find(group => group.service === id && group.access === method && (!plan || group.accountId === planId));
  showForm(existing ? 'append' : 'create', existing?.id);
  service = choice;
  access = method;
  const direct = method === 'api';
  const native = method === 'googleAccount';
  needsLogin = method === 'account' && !existing?.hasKey;
  byId('accessRow').hidden = false;
  byId('connectionDetails').hidden = true;
  byId('label').required = byId('endpoint').required = false;
  byId('label').value = choice.label;
  byId('format').value = direct ? choice.format : 'openai';
  renderEfforts([]);
  byId('title').textContent = choice.label;
  byId('scope').textContent = native ? 'Antigravity manages your Google sign-in and shows the models available to that account in its chat picker.'
    : plan ? planProfile()?.sharing
      ? (planProfile().email || planProfile().label) + ' · ' + plural(existing?.models.length || 0, 'model') + ' in Antigravity.'
      : 'Sign in to use your eligible ChatGPT plan in Antigravity chat and Swarm workers. OpenAI will ask you to allow plan usage.'
    : direct && id === 'anthropic' ? 'The native Antigravity chat connects to Anthropic with an API key. Claude subscription sign-in is available in Claude Code.'
    : direct ? 'Connect directly to the ' + choice.company + ' API.'
    : 'Use an OpenRouter account to access ' + choice.label + ' models. OpenRouter handles usage and billing.';
  for (const button of byId('quick').children) button.setAttribute('aria-pressed', String(button.dataset.service === id));
  byId('direct').setAttribute('aria-pressed', String(direct));
  byId('account').setAttribute('aria-pressed', String(method === 'account'));
  byId('googleAccount').hidden = !catalog.nativeActions || id !== 'google';
  byId('googleAccount').setAttribute('aria-pressed', String(native));
  byId('chatgptAccount').hidden = id !== 'openai';
  byId('chatgptAccount').setAttribute('aria-pressed', String(plan));
  byId('nativePicker').hidden = !catalog.nativeActions || (!native && !(plan && planProfile()?.sharing && existing?.models.length));
  if (plan) {
    const profiles = catalog.profiles || [];
    byId('planProfileRow').hidden = !profiles.length;
    byId('planProfile').replaceChildren(...profiles.map(p => option(p.id, p.label + (p.email ? ' · ' + p.email : ''))), option('', 'Use another account'));
    byId('planProfile').value = planId;
    byId('planUsage').hidden = !planProfile()?.connected;
    byId('planReconnect').hidden = !planProfile()?.sharing;
    byId('planLogout').hidden = !planProfile()?.connected;
  }
  byId('keyRow').hidden = !direct;
  byId('key').required = direct && !existing?.hasKey;
  byId('key').placeholder = existing?.hasKey ? 'Leave blank to use the saved key' : choice.company + ' API key';
  byId('keys').hidden = !direct;
  byId('newModels').hidden = true;
  byId('preview').hidden = !direct;
  byId('fetch').textContent = 'Preview models';
  byId('idsHelp').textContent = 'Leave empty to add all available chat models, or preview and filter the catalog.';
  setSaveLabel();
  if (!plan && existing?.hasKey) request('discover');
  else if (direct) byId('key').focus({ preventScroll: true });
}
byId('connections').addEventListener('change', event => {
  const group = catalog.groups.find(item => item.id === event.target.value);
  if (group?.accountId) chooseService('openai', 'chatgptAccount', group.accountId);
  else if (group) showForm('edit', group.id);
});
byId('add').addEventListener('click', () => { showForm('create'); byId('label').focus(); });
byId('append').addEventListener('click', () => {
  const group = catalog.groups.find(item => item.id === selectedId);
  if (group?.service) chooseService(group.service, group.access);
  else { showForm('append', selectedId); byId('modelIds').focus(); }
});
byId('direct').addEventListener('click', () => { if (access !== 'api') chooseService(service.id, 'api'); });
byId('account').addEventListener('click', () => { if (access !== 'account') chooseService(service.id, 'account'); });
byId('googleAccount').addEventListener('click', () => { if (access !== 'googleAccount') chooseService('google', 'googleAccount'); });
byId('chatgptAccount').addEventListener('click', () => chooseService('openai', 'chatgptAccount'));
byId('planProfile').addEventListener('change', event => chooseService('openai', 'chatgptAccount', event.target.value));
byId('planUsage').addEventListener('click', () => request('planUsage'));
byId('planLogout').addEventListener('click', () => request('planLogout'));
byId('planReconnect').addEventListener('click', () => request('planLogin'));
byId('nativePicker').addEventListener('click', () => request('nativePicker'));
byId('keys').addEventListener('click', () => bridge.postMessage({ type: 'keys', service: service.id }));
byId('stopLogin').addEventListener('click', () => bridge.postMessage({ type: 'cancelLogin' }));
byId('cancel').addEventListener('click', () => showForm('edit', selectedId || catalog.groups[0].id));
byId('refresh').addEventListener('click', () => { setBusy(true); bridge.postMessage({ type: 'refresh' }); });
byId('preset').addEventListener('change', () => {
  invalidateResults();
  const preset = catalog.presets.find(item => item.id === byId('preset').value);
  if (!preset) return;
  if (mode === 'create' && (!byId('label').value || catalog.presets.some(p => p.label === byId('label').value))) {
    byId('label').value = preset.id === 'custom' ? '' : preset.label;
  }
  if (preset.defaultUrl) byId('endpoint').value = preset.defaultUrl;
  byId('format').value = preset.apiFormat;
  renderEfforts();
});
byId('format').addEventListener('change', () => { invalidateResults(); renderEfforts(); });
byId('endpoint').addEventListener('input', invalidateResults);
byId('key').addEventListener('input', invalidateResults);
byId('modelIds').addEventListener('input', setSaveLabel);
byId('filter').addEventListener('input', applyFilter);
byId('fetch').addEventListener('click', () => { if (byId('key').reportValidity()) request('discover'); });
byId('preview').addEventListener('click', () => { if (byId('key').reportValidity()) request('discover'); });
byId('levels').addEventListener('change', renderDefaultEffort);
byId('clear').addEventListener('change', () => {
  byId('key').disabled = byId('clear').checked;
  if (byId('clear').checked) byId('key').value = '';
});
function request(type) {
  if (busy) return;
  const draft = {
    mode, id: selectedId, service: service?.id, access, provider: byId('preset').value, format: byId('format').value,
    accountId: access === 'chatgptAccount' ? planId : undefined,
    label: byId('label').value, endpoint: byId('endpoint').value, apiKey: byId('key').value, clearKey: byId('clear').checked,
    modelIds: byId('modelIds').value, efforts: selectedLevels(), defaultEffort: byId('defaultEffort').value,
    contextWindow: byId('context').value, maxOutputTokens: byId('output').value,
  };
  setBusy(true);
  if (type === 'signin' || type === 'planLogin') {
    byId('stopLogin').hidden = false;
    notice('Complete sign-in in your browser. Your model list will appear here.');
  }
  if (type === 'discover' || type === 'connect' || type === 'planSync') notice('Reading the provider’s model catalog…');
  bridge.postMessage({ type, draft });
}
byId('editor').addEventListener('submit', event => {
  event.preventDefault();
  if (access === 'chatgptAccount') return request(planProfile()?.sharing ? 'planSync' : 'planLogin');
  request(access === 'googleAccount' ? 'nativeLogin' : needsLogin ? 'signin' : mode !== 'edit' && !byId('modelIds').value.trim() ? 'connect' : 'save');
});

window.addEventListener(window.swarmProviderBridge ? 'provider-reply' : 'message', event => {
  const message = window.swarmProviderBridge ? event.detail : event.data;
  if (message?.type === 'native') { setBusy(false); notice(message.text); return; }
  if (message?.type === 'found') {
    needsLogin = false;
    byId('stopLogin').hidden = true;
    byId('newModels').hidden = false;
    byId('preview').hidden = true;
    fetched = message;
    byId('filter').value = '';
    byId('filterRow').hidden = !message.ids.length;
    applyFilter();
    setBusy(false);
    notice(message.ids.length ? plural(message.ids.length, 'new model') + ' available to add.'
      : message.total ? 'All advertised models are already configured.' : 'The provider returned no chat models.');
    return;
  }
  if (message?.type === 'error') {
    setBusy(false);
    byId('stopLogin').hidden = true;
    if (!catalog) byId('totals').textContent = 'Catalog unavailable';
    if (mode === 'create' && !service) byId('connectionDetails').open = true;
    notice(message.text, true);
    return;
  }
  if (message?.type !== 'catalog') return;
  const initial = !catalog;
  catalog = message.view;
  const groups = catalog.groups;
  byId('totals').textContent = plural(groups.length, 'connection') + ' · ' + plural(groups.reduce((total, group) => total + group.models.length, 0), 'model');
  byId('connections').replaceChildren(...groups.map(group => option(group.id, group.label + ' — ' +
    (group.accountId ? 'ChatGPT account' : group.access === 'account' ? 'OpenRouter account' : group.access === 'api' ? 'Direct API' : group.endpoint + ' · ' + catalog.formats[group.format]))));
  const blank = option('', groups.length ? 'New provider' : 'No saved connections');
  blank.disabled = true;
  byId('connections').add(blank);
  const group = groups.find(item => item.id === (message.result?.id || selectedId)) || groups[0];
  byId('quick').replaceChildren(...catalog.services.map(choice => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.dataset.service = choice.id;
    button.textContent = choice.label;
    button.addEventListener('click', () => chooseService(choice.id));
    return button;
  }));
  setBusy(false);
  if (message.plan || group?.accountId) chooseService('openai', 'chatgptAccount', message.plan?.id ?? group?.accountId ?? '');
  else showForm(group ? 'edit' : 'create', group?.id);
  if (initial) { byId('pageTitle').focus({ preventScroll: true }); window.scrollTo(0, 0); }
  if (message.result) notice(message.result.modified ? 'Saved settings for ' + plural(message.result.count, 'model') + '.' : 'These settings are already saved.');
  if (message.plan) notice(message.plan.text, !!message.plan.error);
});
bridge.postMessage({ type: 'ready' });
