/** Addon-owned channels only; vendor desktop APIs are left intact. */
import { app, ipcMain, shell } from 'electron';
import * as path from 'node:path';
import * as cryptoStore from './cryptoStore';
import { createModelManager } from './modelManagement';
import { createModelActions } from './modelActions';
import { sharedModelDirectory } from './sharedDirectory';
import { configureDesktopModelDirectory } from './proxy';

export function registerCustomModelHandlers(): void {
  const directory = process.platform === 'win32'
    ? sharedModelDirectory(process.env.LOCALAPPDATA, app.getPath('home'))
    : path.join(app.getPath('home'), '.gemini', 'antigravity');
  configureDesktopModelDirectory(directory);
  cryptoStore.configureCredentialDirectory(directory);
  const manager = createModelManager(directory, cryptoStore, (url) =>
    shell.openExternal(url),
  );
  const handle = (channel: string, action: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return await action(...args);
      } catch (error) {
        if (channel === 'storage:get-custom-models' || channel === 'storage:export-custom-models') throw error;
        const status = (error as { status?: number }).status;
        return { success: false, error: (error as Error).message, ...(status ? { status } : {}) };
      }
    });
  };
  for (const [channel, action] of Object.entries(createModelActions(manager))) handle(channel, action);
}
