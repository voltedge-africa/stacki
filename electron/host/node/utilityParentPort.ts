// Loaded (`--require`) into every process utilityFork.ts starts, before the process's own script: gives it the
// `process.parentPort` an Electron utility process has, over the channel Node gives a forked child.
import type { EventEmitter } from 'node:events';

interface ParentPort {
  readonly on: (event: 'message', listener: (event: { readonly data: unknown }) => void) => void;
  readonly postMessage: (message: unknown) => void;
}

const parentPort: ParentPort = {
  // Listening starts here and not above: Node holds messages back until the first listener, so none is lost that
  // arrives while the script is still loading.
  on: (_event, listener) => {
    process.on('message', (data: unknown) => listener({ data }));
  },
  postMessage: (message) => {
    process.send?.(message);
  },
};

if (process.send !== undefined) {
  Reflect.set(process, 'parentPort', parentPort);
  // The server went, however it went: nobody is left to answer. Electron ends its utility processes the same way.
  const channel: EventEmitter = process;
  channel.once('disconnect', () => process.exit(0));
}

const title = process.env['WEBSTUDIO_SERVICE_NAME'];
if (title !== undefined) {
  // For this process alone, not for what it starts.
  delete process.env['WEBSTUDIO_SERVICE_NAME'];
  if (title !== '') {
    process.title = title;
  }
}
