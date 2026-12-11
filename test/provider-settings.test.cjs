'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadProviderSettings } = require('../extension/provider-settings.cjs');
const { modelsIn } = require('../extension/swarm-model-settings.cjs');

const adapter = path.resolve(__dirname, '../adapter');
function fixture(t, entries) {
  const directory = fs.mkdtempSync(path.join(__dirname, 'qa-providers-'));
  const file = path.join(directory, 'custom_models.json');
  fs.writeFileSync(file, JSON.stringify({ models: entries }));
  t.after(() => {
    for (const name of ['custom_models.json', '.model-credentials-key']) fs.rmSync(path.join(directory, name), { force: true });
    fs.rmdirSync(directory);
  });
  return { directory, file, settings: loadProviderSettings(adapter, directory) };
}

test('adding and editing a connection uses the adapter store and exposes new worker efforts', async t => {
  const { directory, file, settings } = fixture(t, []);
  const input = { mode: 'create', provider: 'custom', format: 'responses', endpoint: 'https://models.example.test/v1/responses',
    label: 'Local models', modelIds: 'provider/test-alpha\nprovider/test-beta', apiKey: 'fixture-secret-alpha',
    efforts: ['low', 'xhigh'], defaultEffort: 'low', contextWindow: '128000', maxOutputTokens: '8192' };
  const result = await settings.save(settings.read().version, input);
  const saved = settings.read();
  assert.equal(result.count, 2);
  const group = saved.view.groups[0];
  assert.equal(group.label, 'Local models');
  assert.equal(group.hasKey, true);
  assert.equal(group.models.length, 2);
  assert.ok(!JSON.stringify(saved.view).includes(input.apiKey));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(input.apiKey));
  assert.deepEqual(modelsIn(directory).map(m => m.levels), [['low', 'xhigh'], ['low', 'xhigh']]);
  const edit = { ...input, id: group.id, mode: 'edit', apiKey: '' };
  const before = fs.readFileSync(file, 'utf8');
  assert.equal((await settings.save(saved.version, edit)).modified, false);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  await assert.rejects(settings.save(saved.version, { ...edit, endpoint: 'https://other.example/v1/responses' }), /fresh API key/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const newKey = 'fixture-secret-beta';
  await settings.save(saved.version, { ...edit, endpoint: 'https://other.example/v1/responses', apiKey: newKey });
  await assert.rejects(settings.save(saved.version, edit), /catalog changed/);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(newKey));
  const codec = require(path.join(adapter, 'dist', 'cryptoStore.js'));
  const records = JSON.parse(fs.readFileSync(file, 'utf8')).models;
  for (const entry of records) {
    assert.equal(codec.decryptString(entry.apiKey), newKey);
    assert.equal(entry.contextWindow, 128000);
    assert.equal(entry.maxOutputTokens, 8192);
  }
  const latest = settings.read();
  const append = { mode: 'append', id: latest.view.groups[0].id, modelIds: 'vendor/third', apiKey: newKey };
  await assert.rejects(settings.save(latest.version, { ...append, modelIds: records[0].externalModelName }), /unique/);
  await settings.save(latest.version, { ...append, apiKey: '' });
  const appended = JSON.parse(fs.readFileSync(file, 'utf8')).models.at(-1);
  assert.equal(codec.decryptString(appended.apiKey), newKey);
  assert.equal(settings.read().view.groups[0].models.length, 3);
});

test('group edits preserve each credential, model metadata and undisplayed URL parameters', async t => {
  const url = 'https://provider.example/v1/responses?subscription=fixture-query';
  const model = {
    provider: 'custom', apiFormat: 'responses', apiUrl: url, contextWindow: 196608, maxOutputTokens: 32768,
    supportsThinking: true, supportsVision: true, reasoningEffort: 'low', supportedReasoningEfforts: ['low', 'high'],
    nativeRoles: ['executor'], extraBody: { custom_hint: 4 },
  };
  const entries = ['first', 'second'].map(id => ({ ...model, name: 'models/' + id, externalModelName: id, displayName: 'Local · ' + id,
    apiKey: 'fixture-' + id, customHeaders: { 'X-Example': 'header-' + id } }));
  const other = { name: 'models/other', externalModelName: 'other', provider: 'ollama', apiUrl: 'http://localhost:11434/v1/chat/completions' };
  const { settings, file } = fixture(t, [...entries, other]);
  const { view, version } = settings.read();
  assert.ok(!JSON.stringify(view).match(/fixture-query|fixture-first|header-second/));
  const group = view.groups[0];
  assert.equal(group.hiddenParams, true);
  const edit = { mode: 'edit', id: group.id, provider: 'custom', format: 'openai', endpoint: group.endpoint, apiKey: '' };
  await assert.rejects(settings.save(version, { mode: 'append', id: group.id, modelIds: 'third' }), /different keys/);
  await assert.rejects(settings.save(version, { ...edit, endpoint: 'https://other.example/api', apiKey: 'new-fixture' }), /header credentials/);
  await settings.save(version, edit);
  const codec = require(path.join(adapter, 'dist', 'cryptoStore.js'));
  const updated = JSON.parse(fs.readFileSync(file, 'utf8')).models;
  assert.deepEqual(updated[2], other);
  entries.forEach((entry, i) => {
    for (const field of Object.keys(entry).filter(key => !['apiFormat', 'apiKey', 'customHeaders'].includes(key))) {
      assert.deepEqual(updated[i][field], entry[field]);
    }
    assert.equal(codec.decryptString(updated[i].apiKey), entry.apiKey);
    assert.equal(codec.decryptString(updated[i].customHeaders['X-Example']), entry.customHeaders['X-Example']);
  });
});

test('invalid model parameters do not partially save the batch', async t => {
  const { settings, file } = fixture(t, []);
  const draft = { mode: 'create', provider: 'google', format: 'google', endpoint: 'https://example.test/v1beta',
    label: 'Gemini', modelIds: 'one\ntwo', efforts: ['low', 'ultra'], defaultEffort: 'low' };
  const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(settings.save(settings.read().version, draft), /supportedReasoningEfforts/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  await assert.rejects(settings.save(settings.read().version, { ...draft, efforts: [], contextWindow: 100, maxOutputTokens: 200 }), /smaller/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
