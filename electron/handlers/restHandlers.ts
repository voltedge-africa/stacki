// The two calls of the editor's rest (shared/ipc/hostAsks.ts): keep the record and let the page process go, and give
// the record to the page that replaced it. Where the shell cannot start a fresh process the page is told to go to its
// resting document itself.
import type { PlatformShell } from '../host/platformHost';
import type { RestKeeper } from '../app/restKeeper';
import type { MainHost } from './mainHost';

/**
 * How long a new process has to show its resting page before the editor is asked for instead. `ok` from the shell says
 * it took the call, not that anything loaded, and a window left with nothing in it has no way back of its own.
 */
const GREETING_MS_MAX = 15_000;

export function registerRestHandlers(host: Pick<MainHost, 'ipcMain'>, keeper: RestKeeper, shell: Pick<PlatformShell, 'freshPage'>): void {
  const { ipcMain } = host;
  ipcMain.handle('rest:keep', async (_event, { id, record }) => {
    const server = keeper.server();
    keeper.keep(id, record);
    if (server === undefined || !server.askedByShell()) {
      return { by: 'page' as const };
    }
    const fresh = await shell.freshPage({ url: server.restingAddress(id) });
    if (!fresh.ok) {
      if (fresh.error.kind === 'failed') {
        console.warn('[rest] a fresh page was not started:', fresh.error.message);
      }
      return { by: 'page' as const };
    }
    setTimeout(() => {
      if (!keeper.greeted(id)) {
        console.warn('[rest] the resting page did not load; asking for the editor');
        void shell.freshPage({ url: server.returnAddress(id) });
      }
    }, GREETING_MS_MAX).unref();
    return { by: 'fresh' as const };
  });
  ipcMain.handle('rest:take', (_event, { id }) => ({ record: keeper.take(id) }));
}
