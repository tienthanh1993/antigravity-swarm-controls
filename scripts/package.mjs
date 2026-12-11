import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { REQUIRED_BUILD_FILES } from '../adapter/scripts/deploy.mjs';
const require = createRequire(import.meta.url);
const { createVSIX } = require('@vscode/vsce');
const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = require('../package.json');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-vsix-'));
const out = path.join(root, 'outputs');
function copy(file, filter) {
  fs.cpSync(path.join(root, file), path.join(stage, file), { recursive: true, filter });
}
try {
  for (const file of ['package.json', 'README.md', 'LICENSE', 'NOTICE', 'install.ps1',
    'adapter/LICENSE', 'adapter/chatgpt-account.cjs', 'adapter/chatgpt-request.cjs', 'adapter/chatgpt-vault.cjs']) copy(file);
  // Package runtime assets explicitly. Local catalogs and settings can sit alongside source files.
  for (const file of [
    'activate.cjs', 'board-id.cjs', 'catalog.cjs', 'chat-id.cjs', 'chatgpt-account.cjs',
    'native-plugin.cjs', 'native-viewer.cjs', 'provider-editor.cjs', 'provider-editor.css',
    'provider-editor.html', 'provider-editor.js', 'provider-oauth.cjs', 'provider-services.cjs',
    'provider-session.cjs', 'provider-settings.cjs', 'setup.cjs', 'swarm-controls.cjs',
    'swarm-current-chat.ps1', 'swarm-model-settings.cjs', 'swarm-preview.cjs', 'viewer-host.cjs',
    'swarm-chat-actions/board-id.cjs', 'swarm-chat-actions/chat-actions.cjs',
    'swarm-chat-actions/hooks.json', 'swarm-chat-actions/plugin.json',
    ...['app.css', 'app.js', 'main.mjs', 'sidecar.json', 'workers.html']
      .map(name => 'swarm-chat-actions/sidecars/model_controls/' + name),
  ]) copy('extension/' + file);
  for (const name of ['ide', 'desktop-service', 'deploy', 'runtime-patch', 'language-server-binary-patch']) copy('adapter/scripts/' + name + '.mjs');
  for (const name of new Set([...REQUIRED_BUILD_FILES, 'standaloneService.js', 'modelDelegation.js', 'browserLauncher.js'])) copy('adapter/dist/' + name);
  // Only pinned production dependencies enter the VSIX. Resolve nested package versions from the lockfile.
  const packages = require('../package-lock.json').packages;
  for (const [location, entry] of Object.entries(packages)) {
    if (!location || entry.dev || !fs.existsSync(path.join(root, location))) continue;
    const base = path.join(root, location);
    copy(location, file => {
      const relative = path.relative(base, file).split(path.sep).join('/');
      if (relative === 'node_modules' || relative.startsWith('node_modules/')) return false;
      if (entry.version === manifest.dependencies.typescript && location === 'node_modules/typescript') {
        return ['', 'package.json', 'lib', 'lib/typescript.js', 'LICENSE.txt', 'ThirdPartyNoticeText.txt'].includes(relative);
      }
      return !/\.map$|\.d\.(?:c|m)?ts$/.test(relative);
    });
  }
  const pkg = { ...manifest };
  delete pkg.devDependencies;
  delete pkg.scripts;
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.writeFileSync(path.join(stage, '.vscodeignore'), '**/*.map\n');
  fs.mkdirSync(out, { recursive: true });
  const filename = manifest.name + '-' + manifest.version + '.vsix';
  await createVSIX({ cwd: stage, packagePath: path.join(out, filename), useYarn: false });
  console.log(filename);
} finally { fs.rmSync(stage, { recursive: true, force: true }); }
