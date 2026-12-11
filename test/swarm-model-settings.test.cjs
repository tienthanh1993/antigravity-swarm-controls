'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { adapterDataDirectory, modelsIn, describeSelection, readDefaults, saveSelection } = require('../extension/swarm-model-settings.cjs');

test('an unpackaged IDE finds the packaged adapter catalog and prefers an existing standard store', t => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-data-path-'));
  t.after(() => fs.rmSync(local, { recursive: true, force: true }));
  const standard = path.join(local, 'AntigravityAddModel');
  const packaged = path.join(local, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'AntigravityAddModel');
  fs.mkdirSync(standard);
  assert.equal(adapterDataDirectory(local), standard);
  assert.deepEqual(modelsIn(standard), []);
  fs.mkdirSync(packaged, { recursive: true });
  fs.writeFileSync(path.join(packaged, 'custom_models.json'), JSON.stringify({ models: [{ name: 'packaged' }] }));
  assert.equal(modelsIn(adapterDataDirectory(local))[0].name, 'packaged');
  fs.writeFileSync(path.join(standard, 'custom_models.json'), JSON.stringify({ models: [{ name: 'standard' }] }));
  assert.equal(modelsIn(adapterDataDirectory(local))[0].name, 'standard');
});

test('saving model and effort changes only the chosen role and preserves the catalog', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-role-settings-'));
  const catalog = JSON.stringify({ models: [
    { name: 'models/sol', displayName: 'Sol', externalModelName: 'sol', provider: 'direct', reasoningEffort: 'low', supportedReasoningEfforts: ['low', 'high'] },
    { name: 'models/legacy', externalModelName: 'legacy' },
    { name: 'models/off', enabled: false },
  ] });
  const source = path.join(directory, 'custom_models.json');
  const defaults = path.join(directory, 'agent-models.json');
  fs.writeFileSync(source, catalog);
  fs.writeFileSync(defaults, JSON.stringify({ browser: 'stable', extra: { preserve: true } }));
  t.after(() => { fs.unlinkSync(source); fs.unlinkSync(defaults); fs.rmdirSync(directory); });
  const models = modelsIn(directory);
  assert.equal(models.length, 2);
  assert.equal(describeSelection(models, 'direct/sol@high'), 'Sol · high');
  assert.equal(await saveSelection(directory, 'swarm', undefined, 'models/sol', 'high'), 'models/sol@high');
  await assert.rejects(saveSelection(directory, 'swarm', undefined, 'models/legacy'), /changed in another/);
  await assert.rejects(saveSelection(directory, 'swarm', 'models/sol@high', 'models/sol', 'ultra'), /no longer available/);
  await assert.rejects(saveSelection(directory, 'swarm', 'models/sol@high', 'models/off'), /no longer available/);
  assert.equal(await saveSelection(directory, 'swarm', 'models/sol@high', 'models/sol', 'low'), 'models/sol');
  assert.equal(await saveSelection(directory, 'swarm', 'models/sol', 'models/legacy'), 'models/legacy');
  await saveSelection(directory, 'swarm', 'models/legacy');
  assert.deepEqual(readDefaults(directory), { browser: 'stable', extra: { preserve: true } });
  assert.equal(fs.readFileSync(source, 'utf8'), catalog);
});
