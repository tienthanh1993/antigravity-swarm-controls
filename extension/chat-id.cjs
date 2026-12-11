'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { chatId } = require('./board-id.cjs');

// A folderless window can lack storageUri. Locate only this extension's own
// random workspaceState marker, never a "most recently used" workspace.
function locateState(directory, marker) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const filename = path.join(directory, item.name, 'state.vscdb');
    if (!fs.existsSync(filename)) continue;
    let db;
    try {
      db = new DatabaseSync(filename, { readOnly: true });
      const row = db.prepare("SELECT json_extract(value, '$.previewWindow') AS marker FROM ItemTable WHERE key=?")
        .get('local-workspace.antigravity-swarm-controls');
      if (row?.marker === marker) return filename;
    } catch {
      // An unrelated window can close while the directory is being read.
    } finally { db?.close(); }
  }
}

function selectedId(statePath, summaries, titleHash) {
  const db = new DatabaseSync(statePath, { readOnly: true });
  try {
    // The native IDE updates this workspace key on its main chat's URL-change
    // event and clears it on the new-chat route. Remote hosts use scoped keys.
    const rows = db.prepare("SELECT DISTINCT j.value AS id FROM ItemTable i, json_each(i.value) j " +
      "WHERE i.key=? AND j.type='text' AND (j.key='lastConversationId' OR j.key GLOB 'lastConversationId:*')")
      .all('google.google-antigravity');
    const matches = new Set();
    for (const row of rows) {
      const id = chatId(row.id);
      if (!id) continue;
      const title = summaries.get(id)?.title;
      if (typeof title === 'string' && createHash('sha256').update(title.normalize('NFC')).digest('hex') === titleHash) {
        matches.add(id);
      }
    }
    if (matches.size === 1) return matches.values().next().value;
  } finally { db.close(); }
}

async function main() {
  const [location, titleHash, marker] = process.argv.slice(2);
  if (!/^[a-f0-9]{64}$/.test(titleHash)) return;
  const index = new DatabaseSync(path.join(homedir(), '.gemini', 'antigravity', 'conversation_summaries.db'), { readOnly: true });
  try {
    const summaries = index.prepare('SELECT title FROM conversation_summaries WHERE conversation_id=?');
    const deadline = Date.now() + 3500;
    let statePath = marker ? undefined : location;
    do {
      statePath ??= locateState(location, marker);
      const id = statePath && selectedId(statePath, summaries, titleHash);
      if (id) { process.stdout.write(id); return; }
      await delay(200);
    } while (Date.now() < deadline);
    process.exitCode = 3;
  } finally { index.close(); }
}

main().catch(() => { process.exitCode = 4; });
