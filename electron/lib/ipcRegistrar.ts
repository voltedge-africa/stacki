// A channel's input arrives untyped, whatever carried it (Electron's structured clone, the server's WebSocket).
// Parse before side effects and check each producer's result at compile time without changing wire errors.
import type { ChannelCaller, ChannelRegistry } from '../host/channelRegistry';
import { parseIpcPayload } from '../../shared/ipc/ipcPayloads';
import type { IpcChannel, IpcPayloads } from '../../shared/ipc/ipcPayloads';
import type { IpcResults } from '../../shared/ipc/ipcResults';
import { checkDesignFence } from './designMode/designFence'; // Design mode (experimental): docs/design-mode/REMOVE.md

export function createIpcRegistrar(ipcMain: Pick<ChannelRegistry, 'handle'>) {
  return function handle<K extends IpcChannel>(
    channel: K,
    listener: (event: ChannelCaller, payload: IpcPayloads[K]) => IpcResults[K] | Promise<IpcResults[K]>,
  ): void {
    ipcMain.handle(channel, (event, input: unknown) => {
      const payload = parseIpcPayload(channel, input);
      const fenced = checkDesignFence(channel, payload); // Design mode (experimental): docs/design-mode/REMOVE.md
      if (fenced.kind === 'answer') {
        return fenced.value; // Design mode (experimental): docs/design-mode/REMOVE.md
      }
      return listener(event, payload);
    });
  };
}
