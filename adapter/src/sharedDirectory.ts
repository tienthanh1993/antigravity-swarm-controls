import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** Locate earlier Windows installations without copying model data or credential keys. */
export function sharedModelDirectory(local = process.env.LOCALAPPDATA, home = os.homedir()): string {
  const desktop = path.join(home, '.gemini', 'antigravity');
  if (!local) return desktop;
  const standard = path.join(local, 'AntigravityAddModel');
  const redirected = path.join(local, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'AntigravityAddModel');
  for (const directory of [standard, redirected, desktop]) {
    try {
      fs.statSync(path.join(directory, 'custom_models.json'));
      return fs.realpathSync.native(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return standard;
}
