'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importCatalog } = require('../extension/catalog.cjs');

test('explicit imports preserve local edits and identities and allow the same upstream at two endpoints', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'source.json');
  const store = path.join(dir, 'custom_models.json');
  const options = { file, label: 'Local', endpoint: 'https://first.example.test/v1/responses' };
  const original = { name: 'models/pinned', externalModelName: 'vendor/one', displayName: 'My saved label',
    provider: 'custom', apiFormat: 'responses', apiUrl: options.endpoint, enabled: false, extraBody: { preference: 1 } };
  fs.writeFileSync(store, JSON.stringify({ models: [original], revision: 'keep' }));
  const second = { slug: 'vendor/two', display_name: 'Second', context_window: 64000, max_output_tokens: 4000,
    input_modalities: ['text', 'image'], default_reasoning_level: 'low', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] };
  fs.writeFileSync(file, JSON.stringify({ models: [{ slug: 'vendor/one' }, second] }));
  assert.deepEqual(await importCatalog(dir, options), { available: 2, added: 1 });
  const exported = JSON.parse(fs.readFileSync(store));
  assert.equal(exported.revision, 'keep');
  assert.deepEqual(exported.models[0], original);
  assert.deepEqual(exported.models[1], { name: 'models/local-vendor--two', displayName: 'Local · Second',
    externalModelName: second.slug, provider: 'custom', apiFormat: 'responses', apiUrl: options.endpoint,
    enabled: true, contextWindow: 64000, maxOutputTokens: 4000, supportsVision: true, supportsThinking: true,
    reasoningEffort: 'low', supportedReasoningEfforts: ['low','high'] });
  const other = { ...options, endpoint: 'https://second.example.test/v1/responses' };
  assert.deepEqual(await importCatalog(dir, other), { available: 2, added: 2 });
  const after = fs.readFileSync(store);
  const models = JSON.parse(after).models;
  assert.equal(new Set(models.map(entry => entry.name)).size, 4);
  assert.deepEqual(await importCatalog(dir, other), { available: 2, added: 0 });
  assert.deepEqual(fs.readFileSync(store), after);
});

test('a bad explicit catalog leaves the local store intact and never falls back to other models', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'selected.json');
  const target = path.join(dir, 'custom_models.json');
  const source = { file, label: 'Test', endpoint: 'https://models.example.test/v1/responses' };
  await assert.rejects(importCatalog(dir, source), { code: 'ENOENT' });
  fs.writeFileSync(file, JSON.stringify({ models: [{ id: 'one' }, { id: 'dup' }, { id: 'dup' }] }));
  await assert.rejects(importCatalog(dir, source), /duplicate/);
  fs.writeFileSync(file, JSON.stringify({ models: [{ id: 'one' }, { id: 'invalid', context_window: 2000, max_output_tokens: 9000 }] }));
  await assert.rejects(importCatalog(dir, source), /maxOutputTokens/);
  assert.equal(fs.existsSync(target), false);
});
