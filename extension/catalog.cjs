'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { newModelName } = require('./provider-settings.cjs');
const { withSettingsLock } = require('./swarm-model-settings.cjs');
const { writeJsonAtomic } = require('../adapter/dist/modelStore.js');
const { validateCustomModel } = require('../adapter/dist/schemaValidator.js');

async function importCatalog(directory, source) {
  if (source === undefined) return { added: 0 };
  const { file, label, endpoint, format = 'responses' } = source;
  if (typeof label !== 'string' || !label.trim()) throw new Error('Enter a provider label for the catalog.');
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error('Enter an HTTP or HTTPS endpoint. Configure credentials in Custom Providers.');
  if (!['responses', 'openai', 'anthropic', 'google'].includes(format)) throw new Error('Choose a supported API format.');
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(catalog?.models)) throw new Error('The selected catalog must contain a models array.');
  return withSettingsLock(directory, () => {
    const target = path.join(directory, 'custom_models.json');
    const read = () => fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
    const before = read();
    const document = before === undefined ? { models: [] } : JSON.parse(before.replace(/^\uFEFF/, ''));
    const existing = Array.isArray(document) ? document : document.models;
    if (!Array.isArray(existing)) throw new Error('The existing provider catalog has no model list.');
    const used = new Set(existing.map(model => model.name));
    const saved = new Set(existing.filter(model => model.provider === 'custom' && model.apiFormat === format &&
      URL.canParse(model.apiUrl) && new URL(model.apiUrl).href === url.href).map(model => model.externalModelName));
    const seen = new Set();
    const additions = [];
    for (const entry of catalog.models) {
      const id = entry?.slug ?? entry?.id;
      if (typeof id !== 'string' || !id.trim() || /\s/.test(id) || seen.has(id))
        throw new Error('The selected catalog contains an invalid or duplicate model ID.');
      seen.add(id);
      if (saved.has(id)) continue;
      const levels = entry.supported_reasoning_levels?.map(level => typeof level === 'string' ? level : level.effort);
      const model = {
        name: newModelName(label, id.replaceAll('/', '--'), url.href, used),
        displayName: label.trim() + ' · ' + (entry.display_name || id),
        externalModelName: id, apiFormat: format, provider: 'custom', apiUrl: url.href, enabled: true,
        contextWindow: entry.context_window, maxOutputTokens: entry.max_output_tokens,
        ...(Array.isArray(entry.input_modalities) && { supportsVision: entry.input_modalities.includes('image') }),
        ...(Array.isArray(levels) && { supportsThinking: levels.length > 0 }),
        ...(levels?.length && { reasoningEffort: entry.default_reasoning_level ?? levels[0], supportedReasoningEfforts: levels }),
      };
      const check = validateCustomModel(model);
      if (!check.valid) throw new Error('Invalid catalog model ' + id + '. ' + check.error);
      additions.push(model);
    }
    if (additions.length) {
      existing.push(...additions);
      if (read() !== before) throw new Error('The local model catalog changed during import. Retry the import.');
      writeJsonAtomic(target, document);
    }
    return { available: seen.size, added: additions.length };
  });
}

module.exports = { importCatalog };
