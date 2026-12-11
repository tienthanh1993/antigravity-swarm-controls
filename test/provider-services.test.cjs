'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { services, discoverService } = require('../extension/provider-services.cjs');
const { authorizeOpenRouter } = require('../extension/provider-oauth.cjs');
const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

test('direct discovery goes to the selected vendor and follows its catalog pagination', async () => {
  for (const service of services) {
    let count = 0;
    const read = async (url, headers) => {
      count++;
      const u = new URL(url);
      assert.equal(u.origin, new URL(service.endpoint).origin);
      assert.ok(u.pathname.endsWith('/models'));
      if (service.id === 'anthropic') {
        assert.deepEqual(headers, { 'anthropic-version': '2023-06-01', 'x-api-key': 'test-key' });
        if (count === 1) return { status: 200, data: { data: [{ id: 'claude-a', max_input_tokens: 80000, max_tokens: 4096,
          capabilities: { effort: { high: { supported: true }, low: { supported: false } } } }], has_more: true, last_id: 'claude-a' } };
        assert.equal(u.searchParams.get('after_id'), 'claude-a');
        return { status: 200, data: { data: [{ id: 'claude-b' }], has_more: false } };
      }
      if (service.id === 'google') {
        assert.deepEqual(headers, { 'x-goog-api-key': 'test-key' });
        if (count === 1) return { status: 200, data: { models: [{ name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'],
          inputTokenLimit: 90000, outputTokenLimit: 4096 }], nextPageToken: 'next' } };
        assert.equal(u.searchParams.get('pageToken'), 'next');
        return { status: 200, data: { models: [{ name: 'models/gemini-embedding', supportedGenerationMethods: ['embedContent'] }] } };
      }
      assert.deepEqual(headers, { Authorization: 'Bearer test-key' });
      const ids = service.id === 'openai' ? ['gpt-example', 'whisper-1', 'text-embedding-3-small', 'gpt-image-1'] : ['deepseek-chat'];
      return { status: 200, data: { data: ids.map(id => ({ id })) } };
    };
    const found = await discoverService(service, false, 'test-key', read, levels);
    assert.equal(found.length, service.id === 'anthropic' ? 2 : 1);
    if (service.id === 'anthropic') {
      assert.deepEqual(found[0].supportedReasoningEfforts, ['high']);
      assert.equal(found[0].reasoningEffort, 'high');
      assert.equal(found[0].contextWindow, 80000);
    }
    if (service.id === 'google') assert.equal(found[0].maxOutputTokens, 4096);
  }
});

test('account catalogs separate vendors and preserve reported effort levels and defaults', async () => {
  const data = { data: [{ id: 'openai/gpt-example' }, { id: 'anthropic/claude-a', context_length: 100000,
    top_provider: { max_completion_tokens: 4096 }, reasoning: { supported_efforts: ['high', 'low'], default_effort: 'low' } }] };
  const [model] = await discoverService(services[0], true, '', async url => {
    assert.equal(url, 'https://openrouter.ai/api/v1/models');
    return { status: 200, data };
  }, levels);
  assert.equal(model.id, 'anthropic/claude-a');
  assert.equal(model.maxOutputTokens, 4096);
  assert.deepEqual(model.supportedReasoningEfforts, ['high', 'low']);
  assert.equal(model.reasoningEffort, 'low');
});

test('browser authorization binds the callback and exchanges the code with PKCE', async () => {
  let challenge;
  const open = async address => {
    const auth = new URL(address);
    assert.equal(auth.origin + auth.pathname, 'https://openrouter.ai/auth');
    challenge = auth.searchParams.get('code_challenge');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(auth.searchParams.get('callback_url'));
    assert.equal(callback.hostname, 'localhost');
    callback.searchParams.set('code', 'qa-authorization');
    callback.searchParams.set('state', 'incorrect');
    assert.equal((await fetch(callback)).status, 404);
    callback.searchParams.set('state', auth.searchParams.get('state'));
    assert.equal((await fetch(callback)).status, 200);
    return true;
  };
  const key = await authorizeOpenRouter(open, new AbortController().signal, async (url, init) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/auth/keys');
    const body = JSON.parse(init.body);
    assert.equal(body.code, 'qa-authorization');
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);
    return Response.json({ key: 'qa-issued-key' });
  });
  assert.equal(key, 'qa-issued-key');
});

test('cancelling the browser or denying consent ends the attempt without a key exchange', async () => {
  for (const browserDenies of [true, false]) {
    const controller = new AbortController();
    await assert.rejects(authorizeOpenRouter(async address => {
      if (browserDenies) {
        const callback = new URL(new URL(address).searchParams.get('callback_url'));
        callback.searchParams.set('error', 'access_denied');
        assert.equal((await fetch(callback)).status, 200);
      } else controller.abort();
      return true;
    }, controller.signal, () => assert.fail('Unexpected exchange')), /cancelled/);
  }
});
