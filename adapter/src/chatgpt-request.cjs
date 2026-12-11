'use strict';

const { ChatGPTAccounts, endpoint } = require('./chatgpt-account.cjs');
const namespace = 'antigravity';

function planPayload(body) {
  if (!Array.isArray(body.input)) throw new Error('ChatGPT plan requests require the complete input history.');
  const request = { model: body.model, stream: true, store: false, input: body.input.map(item => {
    if (item.type === 'function_call') return { ...item, namespace };
    if (item.role === 'system') return { ...item, role: 'developer' };
    return item;
  }) };
  for (const field of ['instructions', 'reasoning', 'text', 'include', 'parallel_tool_calls']) {
    if (body[field] !== undefined) request[field] = body[field];
  }
  if (body.tools?.length) {
    if (!body.tools.every(t => t.type === 'function' || t.type === 'custom')) throw new Error('Unsupported ChatGPT plan tool type.');
    request.tools = [{ type: 'namespace', name: namespace, description: 'Tools provided and executed by the Antigravity IDE.', tools: body.tools }];
  }
  if (body.tool_choice !== undefined) request.tool_choice = typeof body.tool_choice === 'object' && body.tool_choice?.type === 'function'
    ? { ...body.tool_choice, namespace } : body.tool_choice;
  return request;
}

async function prepare(model, url, format, body, session) {
  if (url.href !== endpoint || model.apiUrl !== endpoint || format !== 'responses' || model.provider !== 'openai' ||
      model.allowUnauthorized || model.apiKey && model.apiKey !== 'none' || Object.keys(model.customHeaders || {}).length) {
    throw new Error('ChatGPT account models require the official Responses endpoint with verified TLS and account-managed authorization.');
  }
  const payload = planPayload(body);
  const accounts = session ?? new ChatGPTAccounts();
  const token = await accounts.accessToken(model.chatgptAccountId);
  return { payload, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'text/event-stream' } };
}

function checkEvent(event) {
  if (event.type === 'response.incomplete') throw new Error('ChatGPT stopped before completing the response.');
  if (event.type !== 'error' && event.type !== 'response.failed' && !event.error) return;
  const code = event.response?.error?.code || event.error?.code || event.code;
  if (code === 'subscription_sharing_usage_limit_exceeded') throw new Error('ChatGPT plan usage limit reached. Check Manage usage in Custom Providers.');
  if (code === 'subscription_sharing_usage_unavailable') throw new Error('ChatGPT plan usage is unavailable for this account. Check Manage usage in Custom Providers.');
  throw new Error('ChatGPT returned a response error.');
}

// The native generation probe uses buffered JSON. The plan always streams and
// publishes its complete output in response.completed, including any tool calls.
function completedResponse(bytes) {
  let completed;
  for (const block of bytes.replace(/\r\n/g, '\n').split(/\n\n/)) {
    const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data.trim() === '[DONE]') continue;
    const event = JSON.parse(data);
    checkEvent(event);
    if (event.type === 'response.completed') completed = event.response;
  }
  if (!Array.isArray(completed?.output)) throw new Error('The ChatGPT stream ended before response.completed.');
  return completed;
}

module.exports = { prepare, planPayload, checkEvent, completedResponse };
