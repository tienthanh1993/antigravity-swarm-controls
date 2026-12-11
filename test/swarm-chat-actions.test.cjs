'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chatActions } = require('../extension/swarm-chat-actions/chat-actions.cjs');

test('the first invocation of an eligible turn gets all three chat actions in order', t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-chat-ui-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const brain = path.join(profile, '.gemini', 'antigravity', 'brain');
  const coordinator = randomUUID();
  const worker = randomUUID();
  const event = id => ({ conversationId: id, artifactDirectoryPath: path.join(brain, id), hookEventName: 'PreInvocation' });
  const dir = path.join(brain, coordinator, '.system_generated', 'swarm');
  assert.deepEqual(chatActions(event(coordinator), profile), {});
  const fresh = randomUUID();
  assert.deepEqual(chatActions({ ...event(fresh), lastUserInput: 'How do I type /swarm?' }, profile), {});
  const firstTurn = chatActions({ ...event(fresh), lastUserInput: '<USER_REQUEST>\n/swarm Set up the board' }, profile);
  assert.equal(firstTurn.injectSteps.length, 1);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'members.json'), JSON.stringify({ members: { coordinator: { role: 'coordinator' } } }));
  assert.deepEqual(chatActions(event(worker), profile), {});
  assert.deepEqual(chatActions({ ...event(worker), artifactDirectoryPath: path.join(brain, coordinator) }, profile), {});
  const message = chatActions(event(coordinator), profile).injectSteps[0].systemMessage;
  const base = 'antigravity-ide://local-workspace.antigravity-swarm-controls';
  assert.equal(message.systemMessage, '\n' + message.renderInfo.markdown);
  assert.equal(message.renderInfo.title, 'Swarm controls');
  assert.equal(message.renderInfo.markdown,
    '[Open the Swarm UI](' + base + '/board/' + coordinator + ') · [Swarm Models](' + base + '/new-workers) · [Custom Providers](' + base + '/providers)');
  assert.deepEqual(chatActions({ ...event(coordinator), invocationNum: 1 }, profile), {});
  const logs = path.join(brain, coordinator, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const transcript = path.join(logs, 'transcript.jsonl');
  const content = '<SYSTEM_MESSAGE>\nThe following system message was injected by a PreInvocation hook:\n' + message.systemMessage + '\n</SYSTEM_MESSAGE>';
  const record = type => JSON.stringify({ type, content }) + '\n';
  fs.writeFileSync(transcript, record('USER_INPUT'));
  fs.appendFileSync(transcript, record('SYSTEM_MESSAGE').replace(' · [Custom Providers](' + base + '/providers)', ''));
  assert.equal(chatActions(event(coordinator), profile).injectSteps.length, 1);
  fs.appendFileSync(transcript, record('SYSTEM_MESSAGE'));
  assert.deepEqual(chatActions(event(coordinator), profile), {});
});
