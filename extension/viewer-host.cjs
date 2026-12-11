'use strict';

const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

// fork() supplies the IPC connection. A window reload or an unexpected
// extension-host exit closes it and stops this viewer as well.
if (process.connected) {
  process.once('disconnect', () => process.exit(0));
  import(pathToFileURL(join(process.cwd(), 'main.mjs')).href)
    .catch(() => process.exit(1));
}
