// The two calls of the editor's rest (shared/ipc/hostAsks.ts): keep the record and let the page process go, and give
// the record to the page that replaced it. Where the shell cannot start a fresh process the page is told to go to its
// resting document itself.
import { unsupportedFreshPage, type PlatformShell } from '../host/platformHost';
import type { RestKeeper } from '../app/restKeeper';
import type { MainHost } from './mainHost';

export function registerRestHandlers(host: Pick<MainHost, 'ipcMain'>, keeper: RestKeeper, shell: Pick<PlatformShell, 'freshPage'>): void {
  const { ipcMain } = host;
  const freshPage = shell.freshPage ?? unsupportedFreshPage;
  ipcMain.handle('rest:keep', async (_event, { id, record }) => {
    const server = keeper.server();
    keeper.keep(id, record);
    if (server === undefined || !server.askedByShell()) {
      return { by: 'page' as const };
    }
    const fresh = await freshPage({ url: server.restingAddress(id) });
    if (!fresh.ok && fresh.error.code !== 'unsupported') {
      console.warn('[rest] a fresh page was not started:', fresh.error.message);
    }
    return { by: fresh.ok ? ('fresh' as const) : ('page' as const) };
  });
  ipcMain.handle('rest:take', (_event, { id }) => ({ record: keeper.take(id) }));
}
