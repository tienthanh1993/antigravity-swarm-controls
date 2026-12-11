'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const roles = Object.freeze({ swarm: 'New Swarm workers', browser: 'Browser agent', subagent: 'Delegated subagents' });

const { sharedModelDirectory: adapterDataDirectory } = require('../adapter/dist/sharedDirectory.js');
const { readModelConfig } = require('../adapter/dist/modelStore.js');

function readDefaults(directory) {
  const file = path.join(directory, 'agent-models.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Could not read ${file} (${error.code || error.name}).`);
  }
  try {
    const value = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Report only the filename. Configuration files can contain credentials. */ }
  throw new Error(path.basename(file) + ' must contain a JSON object.');
}

function modelsIn(directory) {
  const file = path.join(directory, 'custom_models.json');
  let models;
  try { models = readModelConfig(file); }
  catch (error) { throw new Error('Could not read custom_models.json (' + (error.code || error.name) + ').'); }
  return models.filter(m => typeof m.name === 'string' && m.enabled !== false).map(m => ({
    name: m.name, label: m.displayName || m.externalModelName || m.name,
    upstream: m.externalModelName || '', provider: m.provider || '', effort: m.reasoningEffort,
    levels: Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts.filter(x => typeof x === 'string') : [],
  }));
}

function describeSelection(models, selector) {
  if (selector === undefined) return 'Inherit from parent';
  if (typeof selector !== 'string') return 'Invalid saved selection';
  function match(value) {
    const saved = models.find(m => m.name === value);
    if (saved) return saved;
    const aliases = models.filter(m => m.upstream === value || m.provider + '/' + m.upstream === value);
    return aliases.length === 1 ? aliases[0] : undefined;
  }
  let model = match(selector);
  let effort = model?.effort;
  if (!model) {
    const at = selector.lastIndexOf('@');
    if (at > 0) {
      model = match(selector.slice(0, at));
      effort = selector.slice(at + 1);
      if (!model?.levels.includes(effort)) return selector;
    }
  }
  return model ? [model.label, effort].filter(Boolean).join(' · ') : selector;
}

// Extension hosts in separate IDE windows can save different roles at once.
// Windows releases ownership of a named pipe even if its host exits mid-save.
async function withSettingsLock(directory, operation) {
  const key = createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex');
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once('error', error => reject(error.code === 'EADDRINUSE' ? new Error('Another IDE window is saving settings. Try again.') : error));
    lock.listen('\\\\.\\pipe\\agy-swarm-models-' + key, resolve);
  });
  try {
    return await operation();
  } finally { await new Promise(resolve => lock.close(resolve)); }
}

async function saveSelection(directory, role, expected, name, effort) {
  if (!Object.hasOwn(roles, role)) throw new Error('Unknown worker role.');
  return withSettingsLock(directory, () => {
    const defaults = readDefaults(directory);
    if (defaults[role] !== expected) throw new Error('This role changed in another window. Select it again.');
    let selector;
    if (name !== undefined) {
      const model = modelsIn(directory).find(m => m.name === name);
      if (!model || (effort !== model.effort && !model.levels.includes(effort))) {
        throw new Error('The selected model or effort is no longer available. Reopen Swarm Models.');
      }
      selector = effort === model.effort ? model.name : model.name + '@' + effort;
    }
    if (selector === defaults[role]) return selector;
    if (selector === undefined) delete defaults[role];
    else defaults[role] = selector;
    const target = path.join(directory, 'agent-models.json');
    const temp = target + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(defaults, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
    } finally { fs.rmSync(temp, { force: true }); }
    return selector;
  });
}

module.exports = { adapterDataDirectory, roles, modelsIn, readDefaults, describeSelection, saveSelection, withSettingsLock };
