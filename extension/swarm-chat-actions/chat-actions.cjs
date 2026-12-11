'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chatId } = require('./board-id.cjs');

const extension = 'antigravity-ide://local-workspace.antigravity-swarm-controls';

// A turn can be retried or a hook output can be rejected. Suppress a repeat only
// when the IDE's own transcript contains the previously accepted controls.
function hasRecentControls(artifacts, markdown) {
  let file;
  try {
    file = fs.openSync(path.join(artifacts, '.system_generated', 'logs', 'transcript.jsonl'), 'r');
    const size = fs.fstatSync(file).size;
    const bytes = Buffer.alloc(Math.min(size, 128 * 1024));
    const read = fs.readSync(file, bytes, 0, bytes.length, size - bytes.length);
    for (const line of bytes.toString('utf8', 0, read).split('\n')) {
      if (!line.includes('Swarm')) continue;
      try {
        const step = JSON.parse(line);
        if (step.type === 'SYSTEM_MESSAGE' && typeof step.content === 'string' &&
            step.content.trimEnd().endsWith('\n\n' + markdown + '\n</SYSTEM_MESSAGE>')) return true;
      } catch { /* The tail can start or finish halfway through a record. */ }
    }
  } catch { /* A new conversation may not have a transcript yet. */ }
  finally { if (file !== undefined) fs.closeSync(file); }
  return false;
}

function chatActions(event, profile, desktop = false) {
  const id = chatId(event.conversationId);
  if (!id || id !== event.conversationId || event.hookEventName !== 'PreInvocation' || event.invocationNum > 0) return {};
  if (typeof event.artifactDirectoryPath !== 'string' || !path.isAbsolute(event.artifactDirectoryPath)) return {};

  // The native local board keeps its roster in the coordinator's own artifact directory.
  // Never follow a worker's member record back to its coordinator.
  const artifacts = path.resolve(event.artifactDirectoryPath);
  const owned = ['antigravity', 'antigravity-ide'].some(product =>
    path.relative(path.join(profile, '.gemini', product, 'brain', ...id.split('/')), artifacts) === '');
  if (!owned) return {};
  const swarm = path.join(artifacts, '.system_generated', 'swarm');
  // An explicit /swarm turn also needs settings before its first worker exists.
  const starting = typeof event.lastUserInput === 'string' &&
    /^(?:<USER_REQUEST>\s*)?\/swarm(?:\s|$)/i.test(event.lastUserInput.trimStart());
  if (!starting && !fs.existsSync(path.join(swarm, 'members.json')) && !fs.existsSync(path.join(swarm, 'swarm.json'))) return {};

  const markdown = desktop
    ? 'Open **+ → Swarm** for this board, or **+ → Custom Providers → Swarm Models** to configure new workers.'
    : '[Open the Swarm UI](' + extension + '/board/' + encodeURIComponent(id) +
    ') · [Swarm Models](' + extension + '/new-workers) · [Custom Providers](' + extension + '/providers)';
  if (hasRecentControls(artifacts, markdown)) return {};
  // The IDE prepends a sentence to systemMessage. Start a new paragraph so the
  // actions wrap together in the Agent pane. The JSON hook on 1.5.28
  // uses this text as its native expandable Markdown body.
  return { injectSteps: [{ systemMessage: {
    systemMessage: '\n' + markdown,
    renderInfo: { title: 'Swarm controls', markdown },
  } }] };
}

if (require.main === module) {
  let result = {};
  try {
    if (process.platform === 'win32') {
      const event = JSON.parse(fs.readFileSync(0, 'utf8'));
      result = chatActions(event, os.homedir(), process.env.ANTIGRAVITY_SWARM_CONTROLS_HOST === 'app' && process.env.ANTIGRAVITY_VSCODE_HOST !== '1');
    }
  } catch { /* This optional UI shortcut must never interrupt a chat turn. */ }
  process.stdout.write(JSON.stringify(result));
}

module.exports = { chatActions };
