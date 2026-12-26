// Loads a part of the renderer again when it did not come the first time (vite.config.mts).
//
// In a browser the renderer's chunks come over HTTP, and Chromium cancels every request that waits for a connection when
// the computer's network changes (`net::ERR_NETWORK_CHANGED`): a Wi-Fi hop, a VPN, a container that starts, though the
// server is on this same computer. Opening a project asks for dozens of files at once, so one such moment left it
// closed with "Unable to preload CSS". The network is fine a moment later. Electron reads the same files from the disk.
//
// Every `import()` in the renderer goes through one function of Vite's, its preload helper. It forgets what failed, so
// asking it again asks the network again; a server that is gone fails the last time as it did the first.

import type { Plugin } from 'vite-plus';
import { assert } from '../policy/assert.mts';

const HELPER_ID = '\0vite/preload-helper.js';
const EXPORT = 'export const __vitePreload = ';
/** The pauses before each further try. A server that is really gone is said to be after about a second. */
const PAUSES_MS = [150, 1_000] as const;

/** Vite's preload helper with its function tried again after each pause. */
export function withRetries(helper: string): string {
  const parts = helper.split(EXPORT);
  assert(parts.length === 2, 'steadyImports: Vite’s preload helper exports its function once, as this expects');
  return `${parts.join('const loadOnce = ')}
export const __vitePreload = async (...asked) => {
  for (const pauseMs of ${JSON.stringify(PAUSES_MS)}) {
    try {
      return await loadOnce(...asked);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
  return loadOnce(...asked);
};
`;
}

export const steadyImports: Plugin = {
  name: 'webstudio-steady-imports',
  apply: 'build',
  transform: {
    filter: { id: /vite\/preload-helper\.js$/ },
    handler: (code, id) => (id === HELPER_ID ? { code: withRetries(code), map: { mappings: '' } } : undefined),
  },
};
