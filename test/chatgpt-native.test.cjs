'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable, Writable } = require('node:stream');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const adapter = path.resolve(__dirname, '../adapter');
const { runCustomModelRequest } = require(path.join(adapter, 'dist/proxy/customRequest.js'));
const { ChatGPTAccounts, endpoint } = require(path.join(adapter, 'chatgpt-account.cjs'));

test('native adapter streams and buffers ChatGPT tool calls and replays their results with the worker effort', async t => {
  const requests = [];
  const tool = { type: 'function_call', call_id: 'call_weather', namespace: 'antigravity', name: 'get_weather', arguments: '{"city":"Hue"}' };
  t.mock.method(ChatGPTAccounts.prototype, 'accessToken', async id => { assert.equal(id, 'qa-account'); return 'qa-local-bearer'; });
  t.mock.method(https, 'request', (url, options, callback) => {
    assert.equal(url.href, endpoint);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.headers.Authorization, 'Bearer qa-local-bearer');
    let json = '';
    const req = new Writable({ write(chunk, encoding, done) { json += chunk; done(); } });
    req.setTimeout = () => req;
    req.on('finish', () => {
      const sent = JSON.parse(json);
      requests.push(sent);
      assert.equal(sent.stream, true); assert.equal(sent.store, false);
      assert.equal(sent.reasoning.effort, 'high');
      assert.equal(sent.tools[0].type, 'namespace');
      assert.equal(sent.tools[0].tools[0].name, tool.name);
      assert.ok(sent.instructions.includes('Weather assistant'));
      const afterTool = sent.input.some(item => item.type === 'function_call_output');
      const output = afterTool ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Warm in Hue.' }] } : tool;
      const events = [afterTool ? { type: 'response.output_text.delta', delta: 'Warm in Hue.' } : { type: 'response.output_item.done', output_index: 0, item: tool },
        { type: 'response.completed', response: { status: 'completed', output: [output] } }];
      const upstream = Readable.from(events.map(e => Buffer.from('data: ' + JSON.stringify(e) + '\n\n')));
      Object.assign(upstream, { headers: { 'content-type': 'text/event-stream' }, statusCode: 200 });
      callback(upstream);
    });
    return req;
  });
  const model = { name: 'models/chatgpt-account-test', externalModelName: 'gpt-fixture', provider: 'openai',
    apiFormat: 'responses', apiUrl: endpoint, chatgptAccountId: 'qa-account', supportsThinking: true, reasoningEffort: 'high', maxRetries: 0 };
  const initial = { systemInstruction: { parts: [{ text: 'Weather assistant' }] }, contents: [{ role: 'user', parts: [{ text: 'Weather in Hue?' }] }],
    tools: [{ functionDeclarations: [{ name: tool.name, description: 'Find weather', parameters: { type: 'OBJECT',
      properties: { city: { type: 'STRING' } }, required: ['city'] } }] }] };
  const server = http.createServer(async (req, res) => {
    const body = structuredClone(initial);
    if (req.url === '/followup') body.contents.push({ role: 'model', parts: [{ functionCall: { name: tool.name, args: { city: 'Hue' }, id: tool.call_id } }] },
      { role: 'user', parts: [{ functionResponse: { name: tool.name, id: tool.call_id, response: { result: 'warm' } } }] });
    await runCustomModelRequest(res, model, body, req.url === '/stream', [model], false);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const buffered = await (await fetch(base + '/buffered')).json();
  assert.deepEqual(buffered.candidates[0].content.parts.find(x => x.functionCall).functionCall.args, { city: 'Hue' });
  const stream = await (await fetch(base + '/stream')).text();
  assert.match(stream, /"functionCall":\{"name":"get_weather"/);
  const followup = await (await fetch(base + '/followup')).json();
  assert.ok(followup.candidates[0].content.parts.some(p => p.text === 'Warm in Hue.'));
  const history = requests[2].input;
  const call = history.find(item => item.type === 'function_call');
  assert.equal(call.namespace, 'antigravity');
  assert.equal(call.call_id, history.find(item => item.type === 'function_call_output').call_id);
  assert.equal(requests.length, 3);
});
