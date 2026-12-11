'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadProviderSettings } = require('./provider-settings.cjs');
const { serviceById } = require('./provider-services.cjs');
const { authorizeOpenRouter } = require('./provider-oauth.cjs');
const { ChatGPTAccounts, usageUrl } = require('./chatgpt-account.cjs');

function createProviderSession({ directory, send, openBrowser, nativeAction }) {
  const adapter = path.resolve(__dirname, '../adapter');
  const settings = loadProviderSettings(adapter, directory);
  const accounts = new ChatGPTAccounts(directory);
  let version;
  let discovery;
  let authorization;
  let login;
  let busy = false;
  async function showCatalog(extra = {}) {
    const catalog = settings.read();
    version = catalog.version;
    catalog.view.nativeActions = Boolean(nativeAction);
    catalog.view.profiles = await accounts.profiles();
    await send({ type: 'catalog', view: catalog.view, ...extra });
  }
  async function handle(message) {
    if (message?.type === 'cancelLogin') { login?.abort(); return; }
    if (busy || !message) return;
    if (message.type === 'forget') { authorization = discovery = undefined; await send({ type: 'forgotten' }); return; }
    if (message.type === 'keys') {
      const service = serviceById(message.service);
      if (service) {
        try { if (!await openBrowser(service.keys)) throw new Error(); }
        catch { await send({ type: 'error', text: 'The API key page could not be opened.' }); }
      }
      return;
    }
    if (!['ready', 'refresh', 'discover', 'connect', 'save', 'signin', 'nativeLogin', 'nativePicker',
      'planLogin', 'planSync', 'planLogout', 'planUsage'].includes(message.type)) return;
    busy = true;
    try {
      let result;
      const draft = { ...message.draft };
      const plan = draft.service === 'openai' && draft.access === 'chatgptAccount';
      if (message.type.startsWith('plan')) {
        if (!plan) throw new Error('Choose the ChatGPT account method.');
        let id = draft.accountId;
        try {
          if (message.type === 'planUsage') {
            if (!await openBrowser(usageUrl)) throw new Error('Could not open ChatGPT usage settings.');
            await send({ type: 'native', text: 'Opened ChatGPT usage settings.' });
            return;
          }
          if (!fs.existsSync(path.join(adapter, 'chatgpt-request.cjs'))) throw new Error('The local model adapter needs the ChatGPT account transport.');
          if (message.type === 'planLogout') {
            const revoked = await accounts.disconnect(id);
            await accounts.withAccess(id, false, profile => settings.syncChatGPT(profile, []));
            await showCatalog({ plan: { id, text: revoked ? 'Signed out of ChatGPT.' : 'Signed out on this device. Check connected apps in ChatGPT Settings to confirm revocation.' } });
            return;
          }
          login = new AbortController();
          let profile;
          if (message.type === 'planLogin') {
            profile = await accounts.signIn(id, openBrowser, login.signal);
            id = profile.id;
          } else profile = (await accounts.profiles()).find(item => item.id === id);
          if (!profile?.sharing) {
            if (profile) await accounts.withAccess(id, false, current => settings.syncChatGPT(current, []));
            throw new Error('ChatGPT plan usage is not enabled. Continue with ChatGPT and authorize plan usage for an eligible workspace.');
          }
          const items = await accounts.models(id, login.signal);
          await accounts.withAccess(id, true, current => settings.syncChatGPT(current, items));
          await showCatalog({ plan: { id, text: items.length ? items.length + ' ChatGPT account model' + (items.length === 1 ? '' : 's') +
            ' available in the chat picker and Swarm Models.' : 'This ChatGPT account currently lists no eligible models.' } });
        } catch (error) { await showCatalog({ plan: { id: id || '', error: true, text: error.message || 'ChatGPT connection failed.' } }); }
        return;
      }
      if (message.type === 'nativeLogin' || message.type === 'nativePicker') {
        const signin = message.type === 'nativeLogin';
        if (!(draft.service === 'google' && draft.access === 'googleAccount') && !(plan && !signin)) throw new Error('Choose a native account connection.');
        if (!nativeAction) throw new Error('Open the account menu or model picker in the Antigravity chat.');
        await nativeAction(signin);
        await send({ type: 'native', text: signin ? 'Continue in Antigravity’s sign-in prompt.' : 'Opened the Antigravity chat model picker.' });
        return;
      }
      if (message.type === 'signin') {
        if (!serviceById(draft.service) || draft.access !== 'account' || !['create', 'append'].includes(draft.mode)) throw new Error('Select a service before signing in.');
        login = new AbortController();
        const key = await authorizeOpenRouter(openBrowser, login.signal);
        authorization = { service: draft.service, key };
        login = undefined;
      }
      if (draft.access === 'account' && serviceById(draft.service)) {
        draft.apiKey = authorization?.service === draft.service ? authorization.key : '';
      }
      if (['discover', 'connect', 'signin'].includes(message.type)) {
        discovery = await settings.discover(version, draft);
        if (message.type !== 'connect') {
          await send({ type: 'found', ids: discovery.models.map(model => model.id), total: discovery.total, adjusted: discovery.adjusted });
          return;
        }
        if (!discovery.models.length) throw new Error(discovery.total ? 'All advertised models are already configured.' : 'The service returned no chat models.');
        draft.modelIds = discovery.models.map(model => model.id).join('\n');
      }
      if (message.type === 'save' || message.type === 'connect') result = await settings.save(version, draft, discovery);
      authorization = discovery = undefined;
      await showCatalog({ result });
    } catch (error) {
      await send({ type: 'error', text: error.message || 'Could not open the provider catalog.' });
    } finally { busy = false; login = undefined; }
  }
  function dispose() { login?.abort(); authorization = discovery = undefined; }
  return { handle, dispose };
}

module.exports = { createProviderSession };
