import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

// The deployed addon cannot resolve packages from the adapter checkout.
const license = readFileSync(new URL('../node_modules/jose/LICENSE.md', import.meta.url), 'utf8').trim();
await build({
  input: fileURLToPath(new URL('../src/chatgpt-login.js', import.meta.url)),
  platform: 'node',
  output: {
    file: fileURLToPath(new URL('../dist/chatgpt-login.js', import.meta.url)),
    format: 'cjs',
    banner: `/*! jose\n${license}\n*/`,
  },
});
