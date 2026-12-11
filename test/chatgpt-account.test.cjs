'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ChatGPTAccounts, endpoint, verifyIdentity } = require('../extension/chatgpt-account.cjs');
const { loadProviderSettings } = require('../extension/provider-settings.cjs');
const { modelsIn, saveSelection } = require('../extension/swarm-model-settings.cjs');
const { planPayload, prepare, completedResponse } = require('../adapter/dist/chatgpt-login.js').request;

test('subscription registration, account catalog, worker effort, token rotation and revocation', async t => {
  const directory = await fs.mkdtemp(path.join(__dirname, 'qa-chatgpt-'));
  t.after(async () => { for (const name of await fs.readdir(directory)) await fs.unlink(path.join(directory, name)); await fs.rmdir(directory); });
  const adapter = path.resolve(__dirname, '../adapter');
  const settings = loadProviderSettings(adapter, directory);
  const item = { slug: 'gpt-fixture', display_name: 'GPT test model', visibility: 'list', context_window: 180000, max_output_tokens: 32000,
    supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }], default_reasoning_level: 'medium', input_modalities: ['text', 'image'] };
  const sharing = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
  let url, refreshes = 0, verified = 0, revoked = false, loginCount = 0;
  const http = async (address, options) => {
    if (address.endsWith('/oauth/token')) {
      assert.equal(options.body.get('client_id'), 'oaiapp_fixture');
      assert.equal(options.body.get('resource'), 'https://api.openai.com/v1');
      const refresh = options.body.get('grant_type') === 'refresh_token';
      if (refresh) { refreshes++; assert.equal(options.body.get('refresh_token'), 'test-refresh'); }
      else {
        assert.equal(options.body.get('code'), 'test-code');
        assert.equal(options.body.get('redirect_uri'), url.searchParams.get('redirect_uri'));
        assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), url.searchParams.get('code_challenge'));
      }
      return Response.json({ access_token: refresh ? 'test-renewed' : 'test-access', refresh_token: refresh ? 'test-rotated' : 'test-refresh',
        token_type: 'Bearer', expires_in: refresh ? 3600 : 30, id_token: 'test-identity', scope: sharing });
    }
    if (address.endsWith('/oauth/revoke')) { revoked = options.body.get('token') === 'test-rotated'; return new Response(null, { status: 200 }); }
    assert.equal(address, 'https://api.openai.com/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer test-renewed');
    return Response.json({ models: [item, { visibility: 'hide', slug: 'hidden' }] });
  };
  const clients = [0, 1].map(() => new ChatGPTAccounts(directory, { fetch: http, verify: async (token, clientId, nonce) => {
    assert.equal(token, 'test-identity'); assert.equal(clientId, 'oaiapp_fixture');
    if (nonce) assert.equal(nonce, url.searchParams.get('nonce'));
    verified++;
    return { sub: 'fixture-subject', email: 'member@example.test' };
  } }));
  let host;
  const browser = async address => {
    loginCount++;
    url = new URL(address);
    assert.equal(url.origin + url.pathname, 'https://auth.openai.com/api/accounts/authorize');
    assert.equal(url.searchParams.get('client_id'), loginCount === 1 ? 'dynamic_agent_client' : 'oaiapp_fixture');
    assert.equal(url.searchParams.get('agent_name_hint'), loginCount === 1 ? 'Antigravity Swarm Controls' : null);
    const hostId = url.searchParams.get('ext_agent_host_id');
    assert.match(hostId, /^urn:uuid:/);
    if (host) assert.equal(host, hostId); else host = hostId;
    const cb = new URL(url.searchParams.get('redirect_uri'));
    assert.equal(cb.hostname, '127.0.0.1'); assert.equal(cb.pathname, '/auth/callback');
    cb.search = new URLSearchParams({ code: 'test-code', state: 'wrong-state', client_id: 'oaiapp_fixture' });
    assert.equal((await fetch(cb)).status, 404);
    cb.searchParams.set('state', url.searchParams.get('state'));
    if (loginCount > 1) cb.searchParams.delete('client_id');
    return (await fetch(cb)).ok;
  };
  const profile = await clients[0].signIn('', browser, new AbortController().signal);
  assert.equal(profile.sharing, true);
  assert.deepEqual(await Promise.all(clients.map(client => client.accessToken(profile.id))), ['test-renewed', 'test-renewed']);
  assert.equal(refreshes, 1);
  const list = await clients[1].models(profile.id);
  assert.equal(list.length, 1);
  await settings.syncChatGPT(profile, list);
  await settings.syncChatGPT(profile, list);
  const [model] = modelsIn(directory);
  assert.equal(modelsIn(directory).length, 1);
  assert.deepEqual(model.levels, ['medium', 'high']);
  assert.equal(await saveSelection(directory, 'swarm', undefined, model.name, 'high'), model.name + '@high');
  assert.equal(settings.read().view.groups[0].access, 'chatgptAccount');
  assert.equal(settings.read().view.groups[0].accountId, profile.id);
  const plaintext = await fs.readFile(path.join(directory, 'custom_models.json'), 'utf8');
  assert.doesNotMatch(plaintext, /test-access|test-identity|test-renewed|test-refresh|member@example/);
  assert.equal(JSON.parse(plaintext).models[0].maxOutputTokens, 32000);
  const protectedFile = await fs.readFile(path.join(directory, 'chatgpt-accounts.dpapi'));
  assert.equal(protectedFile.includes('test-rotated'), false);
  assert.equal(await clients[1].disconnect(profile.id), true);
  assert.equal(revoked, true);
  await assert.rejects(clients[0].accessToken(profile.id), /Sign in/);
  await clients[0].withAccess(profile.id, false, p => settings.syncChatGPT(p, []));
  assert.deepEqual(modelsIn(directory), []);
  assert.equal((await clients[0].signIn(profile.id, browser, new AbortController().signal)).id, profile.id);
  assert.ok(verified >= 3);
});

test('native tool history and plan request restrictions survive Responses conversion', async () => {
  const body = { model: 'gpt-fixture', input: [{ type: 'function_call', name: 'read_file', arguments: '{}', call_id: 'call-a' },
    { type: 'function_call_output', call_id: 'call-a', output: 'example' }],
    instructions: 'IDE instructions', tools: [{ type: 'function', name: 'read_file', parameters: { type: 'object' } }],
    reasoning: { effort: 'high' }, max_output_tokens: 10, stream: false, metadata: { x: 1 }, temperature: 1 };
  const model = { provider: 'openai', apiUrl: endpoint, chatgptAccountId: 'registered-profile' };
  const { payload, headers } = await prepare(model, new URL(endpoint), 'responses', body, { accessToken: async id => id === model.chatgptAccountId && 'fixture-token' });
  assert.equal(headers.Authorization, 'Bearer fixture-token');
  assert.equal(payload.store, false); assert.equal(payload.stream, true);
  assert.equal(payload.instructions, body.instructions); assert.equal(payload.reasoning.effort, 'high');
  assert.deepEqual(payload.tools[0].tools, body.tools); assert.equal(payload.input[0].namespace, payload.tools[0].name);
  assert.deepEqual(payload.input[1], body.input[1]); assert.equal('metadata' in payload || 'max_output_tokens' in payload || 'temperature' in payload, false);
  await assert.rejects(prepare(model, new URL('https://another.example/v1/responses'), 'responses', body), /official Responses endpoint/);
  assert.throws(() => planPayload({ ...body, tools: [{ type: 'mcp' }] }), /Unsupported/);
  assert.throws(() => completedResponse('data: [DONE]\n\n'), /before response.completed/);
  assert.throws(() => completedResponse('data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n'), /usage limit/);
});

test('OIDC accepts only the signed identity bound to the issued client and current nonce', async t => {
  const { pathToFileURL } = require('node:url');
  const adapter = path.resolve(__dirname, '../adapter');
  const jose = await import(pathToFileURL(require.resolve('jose', { paths: [adapter] })).href);
  const pair = await jose.generateKeyPair('RS256');
  const jwk = await jose.exportJWK(pair.publicKey);
  Object.assign(jwk, { kid: 'qa-key', alg: 'RS256', use: 'sig' });
  t.mock.method(globalThis, 'fetch', async uri => {
    assert.equal(String(uri), 'https://auth.openai.com/.well-known/jwks.json');
    return Response.json({ keys: [jwk] });
  });
  const claim = nonce => new jose.SignJWT({ nonce, email: 'qa@example.test' }).setProtectedHeader({ alg: 'RS256', kid: 'qa-key' })
    .setIssuer('https://auth.openai.com').setAudience('oaiapp_qa').setSubject('verified-identity').setIssuedAt().setExpirationTime('3m').sign(pair.privateKey);
  const valid = await claim('attempt-one');
  assert.equal((await verifyIdentity(valid, 'oaiapp_qa', 'attempt-one')).sub, 'verified-identity');
  await assert.rejects(verifyIdentity(valid, 'different-client', 'attempt-one'), /could not be verified/);
  await assert.rejects(verifyIdentity(valid, 'oaiapp_qa', 'attempt-two'), /different sign-in/);
});
