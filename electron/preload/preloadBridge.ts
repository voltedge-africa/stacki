// The app's API on window.avb: every call the renderer makes to the main
// process, exposed to the app's own frame only — a previewed site never sees
// it. The members are the rows of the bridge table (shared/ipc/bridgeTable.ts),
// built here over Electron's IPC; the same rows build the bridge of a page that
// reaches the server over a WebSocket (src/ipc/transport/), so the two cannot drift.
import { buildBridge, type BridgeTransport } from '../../shared/ipc/bridgeTable';
import { contextBridge, ipcRenderer, webUtils } from 'electron';

// Types erase here: main parses every payload before it reaches a handler, and the renderer parses every result.
const transport: BridgeTransport = {
  invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
  send: (channel, payload) => ipcRenderer.send(channel, payload),
  on: (channel, listener) => {
    const heard = (_event: unknown, payload: unknown): void => listener(payload);
    ipcRenderer.on(channel, heard);
    return () => ipcRenderer.removeListener(channel, heard);
  },
};

// The boot path (electron/boot/bootChannels.ts): the seed for the first render, read synchronously here so it is
// already in the page before any script runs, a save for the snapshot, and the report that the real shell painted.
// The seed stays `unknown` until src/lib/bootSeed.ts parses it.
function exposeBoot(): void {
  const seed: unknown = ipcRenderer.sendSync('boot:read');
  contextBridge.exposeInMainWorld('webstudioBoot', {
    seed,
    save: (text: string): void => ipcRenderer.send('boot:save', text),
    firstFrame: (): void => ipcRenderer.send('boot:first-frame'),
  });
}

export function exposeBridge(): void {
  exposeBoot();
  contextBridge.exposeInMainWorld(
    'avb',
    buildBridge(transport, {
      platform: process.platform,
      // OS drag-and-drop: resolve a DOM File to its filesystem path.
      getFilePath: (file: File) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          // Ourselves before Electron 29: the file carried its path as a
          // non-standard property that the shipped typings never declare.
          return 'path' in file && typeof file['path'] === 'string' ? file['path'] : undefined;
        }
      },
    }),
  );
}
