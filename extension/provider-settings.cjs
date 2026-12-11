'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { withSettingsLock } = require('./swarm-model-settings.cjs');
const { services, serviceById, hostedEndpoint, discoverService } = require('./provider-services.cjs');
const { endpoint: planEndpoint } = require('./chatgpt-account.cjs');

const formats = { openai: 'OpenAI Chat Completions', responses: 'OpenAI Responses', anthropic: 'Anthropic Messages', google: 'Google Gemini' };
const digest = value => createHash('sha256').update(value).digest('hex');
const connectionId = (provider, format, url, service) => digest(JSON.stringify(service ? [provider, format, url, service] : [provider, format, url]));
const changed = 'The catalog changed in another window. Refresh Custom Providers before saving.';

function visibleEndpoint(value) {
  const url = new URL(value);
  url.username = url.password = url.search = url.hash = '';
  return url.href;
}

function groupLabel(group, preset) {
  const prefixes = new Set(group.entries.map(entry => {
    const label = entry.displayName || '';
    const index = label.indexOf(' · ');
    return index > 0 ? label.slice(0, index) : '';
  }));
  if (prefixes.size === 1 && !prefixes.has('')) return [...prefixes][0];
  return group.provider === 'custom' ? new URL(group.url).host : preset?.label || group.provider;
}

function newModelName(label, upstream, groupId, used) {
  const slug = value => value.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 96);
  const base = 'models/' + (slug(label) || 'custom') + '-' + (slug(upstream) || 'model');
  let name = base;
  for (let n = 0; used.has(name); n++) name = base + '-' + digest(JSON.stringify([groupId, upstream, n])).slice(0, 10);
  used.add(name);
  return name;
}

function loadProviderSettings(adapter, directory) {
  const dist = path.join(adapter, 'dist');
  const { isMaskedSecret, decodeSecret } = require(path.join(dist, 'modelStore.js'));
  const { createModelManager, requestJson } = require(path.join(dist, 'modelManagement.js'));
  const { PROVIDERS, REASONING_EFFORTS, resolveApiFormat } = require(path.join(dist, 'providers.js'));
  const codec = require(path.join(dist, 'cryptoStore.js'));
  codec.configureCredentialDirectory(directory);
  const filename = path.join(directory, 'custom_models.json');
  const manager = createModelManager(directory, codec);
  const store = manager.store;
  const presets = PROVIDERS.filter(item => item.id !== 'google-cloudcode');
  const getPreset = id => PROVIDERS.find(preset => preset.id === id);

  function revision() {
    try { return digest(fs.readFileSync(filename)); }
    catch (error) { if (error.code === 'ENOENT') return 'empty'; throw error; }
  }
  function groupsInStore() {
    const groups = new Map();
    let entries;
    try { entries = store.list(); }
    catch { throw new Error('Cannot read custom_models.json. Check the adapter catalog and refresh.'); }
    for (const entry of entries) {
      const format = resolveApiFormat(entry.provider, entry.apiFormat);
      const family = entry.provider === 'openrouter' && entry.apiUrl === hostedEndpoint && serviceById(entry.catalogService)?.id;
      const accountId = entry.chatgptAccountId;
      const id = connectionId(entry.provider, format, entry.apiUrl, accountId ? 'chatgpt/' + accountId : family);
      if (!groups.has(id)) groups.set(id, { id, provider: entry.provider, format, url: entry.apiUrl, family, accountId, entries: [] });
      groups.get(id).entries.push(entry);
    }
    return groups;
  }
  function read() {
    const version = revision();
    const groups = Array.from(groupsInStore().values(), group => {
      const { id, provider, format } = group;
      const endpoint = visibleEndpoint(group.url);
      const service = group.family || services.find(item => item.id === provider && item.endpoint === group.url && item.format === format)?.id;
      return {
        id, provider, format, endpoint, hiddenParams: Boolean(new URL(group.url).search),
        label: groupLabel(group, getPreset(provider)), hasKey: group.entries.some(entry => !!entry.apiKey),
        preset: provider, service, accountId: group.accountId,
        access: group.accountId ? 'chatgptAccount' : service ? group.family ? 'account' : 'api' : undefined,
        models: group.entries.filter(entry => !group.accountId || entry.enabled !== false)
          .map(entry => ({ id: entry.externalModelName, label: entry.displayName || entry.externalModelName })),
      };
    });
    if (revision() !== version) throw new Error(changed);
    return { version, view: { groups, presets, formats, efforts: REASONING_EFFORTS, services } };
  }

  function commonKey(group) {
    if (!group.entries.some(entry => !!entry.apiKey)) return '';
    const names = new Set(group.entries.map(entry => entry.name));
    let first;
    for (const entry of store.read()) {
      if (!names.has(entry.name)) continue;
      const value = decodeSecret(entry.apiKey, codec);
      if (first !== undefined && first !== value) throw new Error('This connection uses different keys. Enter the key for the new models.');
      first = value;
    }
    return first || '';
  }

  function connection(groups, draft) {
      if (!['edit', 'create', 'append'].includes(draft.mode)) throw new Error('Choose a provider action.');
      const editing = draft.mode === 'edit';
      const appending = draft.mode === 'append';
      const group = draft.mode === 'create' ? undefined : groups.get(draft.id);
      if (group?.accountId) throw new Error('Manage this connection under ChatGPT account.');
      if (draft.mode !== 'create' && !group) throw new Error(changed);
      const service = serviceById(draft.service);
      if (draft.service && (!service || editing || !['api', 'account'].includes(draft.access))) throw new Error('Choose a service and connection method.');
      const hosted = service && draft.access === 'account';
      const provider = service ? hosted ? 'openrouter' : service.id : appending ? group.provider : draft.provider;
      const format = service ? hosted ? 'openai' : service.format : appending ? group.format : draft.format;
      if (!getPreset(provider) || !Object.hasOwn(formats, format)) throw new Error('Choose a supported provider and API format.');
      if (provider === 'google-cloudcode' && (!editing || group.provider !== provider)) {
        throw new Error('Use the adapter’s Model Manager to connect a Google Cloud Code account pool.');
      }
      let url;
      try {
        const useSaved = group && (appending || draft.endpoint?.trim() === visibleEndpoint(group.url));
        url = service ? hosted ? hostedEndpoint : service.endpoint : useSaved ? group.url : new URL(draft.endpoint.trim()).href;
        const parsed = new URL(url);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) throw new Error();
      } catch { throw new Error('Enter an HTTP or HTTPS endpoint. Put credentials in the API key field.'); }
      let key = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
      if (key && (isMaskedSecret(key) || /^(?:enc:|fallback:|local-gcm:)/.test(key))) throw new Error('Enter the full API key.');
      if (key && draft.clearKey) throw new Error('Choose a new API key or remove the current key.');
      const family = hosted ? service.id : group?.family;
      const targetId = connectionId(provider, format, url, family);
      if ((appending || group?.family) && targetId !== group.id) throw new Error('Choose the matching saved connection.');
      if (appending && !key) key = commonKey(group);
      if (service && !key) throw new Error(hosted ? 'Sign in with OpenRouter to add these models.' : 'Enter your ' + service.company + ' API key.');
      return { group, editing, appending, provider, format, url, key, targetId, service, hosted, family };
  }

  async function discover(expected, draft) {
    if (revision() !== expected) throw new Error(changed);
    const groups = groupsInStore();
    const { provider, format, url, key, targetId, service, hosted } = connection(groups, draft);
    if (provider === 'google-cloudcode') throw new Error('Use the adapter’s Model Manager to discover account-pool models.');
    let models;
    try {
      if (service) {
        models = await discoverService(service, hosted, key, requestJson, REASONING_EFFORTS);
      } else {
        const reply = await manager.discoverModels({ provider, apiFormat: format, apiUrl: url, apiKey: key });
        models = reply.models;
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw new Error(hosted ? 'OpenRouter denied access. Sign in again or check your account.' : 'The provider rejected the API key. Check its access and try again.');
      if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH'].includes(error.code)) throw new Error('Cannot reach the provider. Check the endpoint and try again.');
      throw error;
    }
    if (revision() !== expected) throw new Error(changed);
    const existing = new Set(groups.get(targetId)?.entries.map(entry => entry.externalModelName));
    const available = models.filter(model => !existing.has(model.id));
    const adjusted = available.filter(model => model.contextWindow && model.maxOutputTokens >= model.contextWindow);
    return { id: targetId, total: models.length, models: available, adjusted: adjusted.map(model => model.id) };
  }

  async function save(expected, draft, discovery) {
    return withSettingsLock(directory, () => {
      if (revision() !== expected) throw new Error(changed);
      const groups = groupsInStore();
      const { group, editing, appending, provider, format, url, key, targetId, service, hosted, family } = connection(groups, draft);
      let updates;
      if (editing) {
        const moving = provider !== group.provider || new URL(url).origin !== new URL(group.url).origin;
        if (moving && group.entries.some(entry => Object.keys(entry.customHeaders || {}).length || entry.googleAccounts?.length)) {
          throw new Error('Use the adapter’s Model Manager to replace account or header credentials when changing this provider.');
        }
        if (moving && !key && group.entries.some(entry => !!entry.apiKey)) {
          throw new Error('Enter a fresh API key for the new provider, or remove the saved key before changing the endpoint.');
        }
        if (targetId !== group.id && groups.has(targetId)) throw new Error('A connection already uses this provider, endpoint and format.');
        if (targetId === group.id && !key && !(draft.clearKey && group.entries.some(entry => !!entry.apiKey))) {
          return { id: group.id, count: group.entries.length, modified: false };
        }
        updates = group.entries.map(entry => ({
          ...entry, provider, apiUrl: url, apiFormat: format,
          ...(key || draft.clearKey ? { apiKey: key } : {}),
        }));
      } else {
        const label = String(appending ? groupLabel(group, getPreset(provider)) : service?.label || draft.label || '').trim();
        if (!label) throw new Error('Enter a provider name for the picker.');
        const ids = String(draft.modelIds || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (!ids.length || ids.some(id => /\s/.test(id))) throw new Error('Enter one upstream model ID per line.');
        const existing = new Set(groups.get(targetId)?.entries.map(entry => entry.externalModelName));
        if (new Set(ids).size !== ids.length || ids.some(id => existing.has(id))) throw new Error('Each model ID must be new and unique within this connection.');
        if (appending && !key && group.entries.some(entry => !!entry.apiKey)) throw new Error('Enter the API key for the new models.');
        if (appending && group.entries.some(entry => entry.googleAccounts?.length || Object.keys(entry.customHeaders || {}).length)) {
          throw new Error('Use the adapter’s Model Manager to add models that need account pools or custom headers.');
        }
        const used = new Set([...groups.values()].flatMap(connection => connection.entries.map(entry => entry.name)));
        const efforts = Array.isArray(draft.efforts) ? draft.efforts : [];
        const settings = efforts.length ? { supportedReasoningEfforts: efforts, reasoningEffort: draft.defaultEffort, supportsThinking: true } : {};
        for (const field of ['contextWindow', 'maxOutputTokens']) {
          if (draft[field] !== '' && draft[field] != null) settings[field] = Number(draft[field]);
        }
        const found = new Map(discovery?.id === targetId ? discovery.models.map(model => [model.id, model]) : []);
        if ((hosted || family) && ids.some(id => !id.startsWith(serviceById(family).family + '/') || !found.has(id))) {
          throw new Error('Choose models from the discovered catalog for this service.');
        }
        updates = ids.map(id => {
          const entry = found.get(id);
          const advertised = {};
          for (const field of ['contextWindow', 'maxOutputTokens', 'supportsVision', 'supportsThinking', 'supportedReasoningEfforts', 'reasoningEffort']) {
            if (entry?.[field] !== undefined) advertised[field] = entry[field];
          }
          // The adapter requires output < context. One input token is the smallest
          // possible reservation when a router advertises the whole window as output.
          if (advertised.contextWindow && advertised.maxOutputTokens >= advertised.contextWindow) {
            if (advertised.contextWindow > 1) advertised.maxOutputTokens = advertised.contextWindow - 1;
            else delete advertised.maxOutputTokens;
          }
          return { name: newModelName(label, id, targetId, used), displayName: label + ' · ' + id,
            externalModelName: id, provider, apiUrl: url, apiFormat: format, enabled: true,
            ...(family ? { catalogService: family } : {}),
            ...(key ? { apiKey: key } : {}), ...advertised, ...settings };
        });
      }
      if (revision() !== expected) throw new Error(changed);
      // ModelStore validates all records before writing, encrypts fresh keys and
      // resolves each masked credential against its own model.
      store.import({ models: updates });
      return { id: targetId, count: updates.length, modified: true };
    });
  }
  async function syncChatGPT(profile, items) {
    return withSettingsLock(directory, () => {
      const groups = groupsInStore();
      const id = connectionId('openai', 'responses', planEndpoint, 'chatgpt/' + profile.id);
      const existing = groups.get(id)?.entries || [];
      const previous = new Map(existing.map(entry => [entry.externalModelName, entry]));
      const used = new Set([...groups.values()].flatMap(group => group.entries.map(entry => entry.name)));
      const changes = [];
      const label = 'ChatGPT ' + profile.label;
      for (const item of items) {
        const old = previous.get(item.slug);
        previous.delete(item.slug);
        const { context_window: context, max_output_tokens: output } = item;
        const efforts = [...new Set((Array.isArray(item.supported_reasoning_levels) ? item.supported_reasoning_levels : [])
          .map(value => typeof value === 'string' ? value : value?.effort).filter(value => REASONING_EFFORTS.includes(value)))];
        const record = { ...old, name: old?.name || newModelName(label, item.slug, id, used),
          displayName: label + ' · ' + item.display_name, provider: 'openai', apiFormat: 'responses', apiUrl: planEndpoint,
          externalModelName: item.slug, chatgptAccountId: profile.id, enabled: true };
        for (const key of ['supportedReasoningEfforts', 'reasoningEffort', 'contextWindow', 'maxOutputTokens', 'supportsVision', 'supportsThinking']) delete record[key];
        if (Number.isSafeInteger(context) && context > 0) record.contextWindow = context;
        if (Number.isSafeInteger(output) && output > 0 && (!record.contextWindow || context > 1)) record.maxOutputTokens = context ? Math.min(output, context - 1) : output;
        if (Array.isArray(item.input_modalities)) record.supportsVision = item.input_modalities.includes('image');
        if (efforts.length) Object.assign(record, { supportedReasoningEfforts: efforts,
          reasoningEffort: efforts.includes(item.default_reasoning_level) ? item.default_reasoning_level : efforts[0],
          supportsThinking: efforts.some(level => level !== 'none') });
        changes.push(record);
      }
      for (const entry of previous.values()) if (entry.enabled !== false) changes.push({ ...entry, enabled: false });
      if (changes.length) store.import({ models: changes });
      return { id, count: items.length };
    });
  }
  return { read, discover, save, syncChatGPT };
}

module.exports = { loadProviderSettings, newModelName };
