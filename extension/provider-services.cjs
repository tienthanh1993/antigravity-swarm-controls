'use strict';

const services = [
  { id: 'anthropic', label: 'Claude', company: 'Anthropic', family: 'anthropic', format: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages', keys: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', label: 'ChatGPT / OpenAI', company: 'OpenAI', family: 'openai', format: 'responses',
    endpoint: 'https://api.openai.com/v1/responses', keys: 'https://platform.openai.com/api-keys' },
  { id: 'google', label: 'Gemini', company: 'Google', family: 'google', format: 'google',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta', keys: 'https://aistudio.google.com/apikey' },
  { id: 'deepseek', label: 'DeepSeek', company: 'DeepSeek', family: 'deepseek', format: 'openai',
    endpoint: 'https://api.deepseek.com/v1/chat/completions', keys: 'https://platform.deepseek.com/api_keys' },
];
const hostedEndpoint = 'https://openrouter.ai/api/v1/chat/completions';
const serviceById = id => services.find(item => item.id === id);

function isChatModel(id, item, service) {
  if (!id || /\s/.test(id) || /(?:^|[-/.])(embedding[s]?|whisper|moderation|tts|audio|transcribe|realtime|image|imagine|imagen|veo|sora|nano-banana|deep-research|search-preview)(?:$|[-/.])/i.test(id)) return false;
  if (Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) return false;
  if (Array.isArray(item.architecture?.output_modalities) && !item.architecture.output_modalities.includes('text')) return false;
  if (['embedding', 'image', 'audio', 'rerank', 'moderation'].includes(item.type)) return false;
  if (service === 'openai') return /^(?:gpt-|chatgpt-|o\d(?:$|[-.])|codex(?:$|-))/.test(id);
  if (service === 'google') return /^(gemini|gemma)(?:-|$)/.test(id);
  return true;
}

function modelMetadata(item, id, allowed) {
  const positive = (...values) => values.find(value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000);
  const flag = (...values) => values.find(value => typeof value === 'boolean');
  const caps = item.capabilities || {};
  const effort = caps.effort || {};
  const stated = item.reasoning?.supported_efforts ?? item.thinking_levels ?? item.supportedReasoningEfforts ??
    Object.keys(effort).filter(name => effort[name]?.supported);
  const levels = Array.isArray(stated) ? [...new Set(stated.filter(name => allowed.includes(name)))] : [];
  const defaultLevel = item.reasoning?.default_effort ?? item.reasoningEffort;
  const vision = item.architecture?.input_modalities;
  return {
    id, contextWindow: positive(item.context_length, item.max_input_tokens, item.inputTokenLimit, item.context_window, caps.contextWindow),
    maxOutputTokens: positive(item.max_tokens, item.max_output_tokens, item.outputTokenLimit, item.max_completion_tokens, item.top_provider?.max_completion_tokens, caps.maxOutput),
    supportsVision: flag(item.supportsVision, caps.image_input?.supported, caps.vision, Array.isArray(vision) ? vision.includes('image') : undefined),
    supportsThinking: flag(item.supportsThinking, caps.thinking?.supported, item.thinking, caps.reasoning, levels.length ? true : undefined),
    ...(levels.length ? { supportedReasoningEfforts: levels,
      reasoningEffort: levels.includes(defaultLevel) ? defaultLevel : levels.includes('medium') ? 'medium' : levels[0] } : {}),
  };
}

async function discoverService(service, hosted, key, requestJson, allowed) {
  if (!key && !hosted) throw new Error('Enter your ' + service.company + ' API key.');
  const headers = {};
  const url = new URL(hosted ? hostedEndpoint : service.endpoint);
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|responses|messages)$/, '') + '/models';
  if (!hosted && service.id === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    headers['x-api-key'] = key;
    url.searchParams.set('limit', '100');
  } else if (!hosted && service.id === 'google') {
    headers['x-goog-api-key'] = key;
    url.searchParams.set('pageSize', '100');
  } else if (key) headers.Authorization = 'Bearer ' + key;
  const models = new Map();
  const cursors = new Set();
  const deadline = Date.now() + 30000;
  for (let page = 0; page < 50 && Date.now() < deadline; page++) {
    const { status, data } = await requestJson(url.href, headers);
    if (status !== 200) throw Object.assign(new Error('Model catalog returned HTTP ' + status + '.'), { status });
    const items = data?.data ?? data?.models;
    if (!Array.isArray(items)) throw new Error('The service did not return a model catalog.');
    for (const item of items) {
      const id = typeof item?.id === 'string' ? item.id : typeof item?.name === 'string' ? item.name.replace(/^models\//, '') : '';
      if (!id || hosted && !id.startsWith(service.family + '/')) continue;
      const short = hosted ? id.slice(service.family.length + 1) : id;
      if (!isChatModel(short, item, service.id)) continue;
      models.set(id, modelMetadata(item, id, !hosted && service.id === 'google' ? ['minimal', 'low', 'medium', 'high'] : allowed));
    }
    if (models.size > 10000) throw new Error('Model catalog exceeds 10000 entries.');
    const next = !hosted && (service.id === 'anthropic' && data.has_more ? data.last_id : service.id === 'google' && data.nextPageToken);
    if (!next) {
      if (!hosted && service.id === 'anthropic' && data.has_more) throw new Error('The service omitted its next catalog cursor.');
      return [...models.values()];
    }
    if (typeof next !== 'string' || next.length > 4096 || cursors.has(next)) throw new Error('The service returned an invalid catalog cursor.');
    cursors.add(next);
    url.searchParams.set(service.id === 'google' ? 'pageToken' : 'after_id', next);
  }
  throw new Error('The service exceeded the catalog request limit. Try again.');
}

module.exports = { services, serviceById, hostedEndpoint, discoverService };
