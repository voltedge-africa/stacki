// `window.avb` for a page a browser loaded from the server, where no preload made one (docs/plans/thin-client.md).
//
// Electron's preload builds the bridge over its IPC before the page's first script. A page served over HTTP has no
// preload, so this file builds the same bridge, from the same table (shared/ipc/bridgeTable.ts), over the page's
// WebSocket, and stands in for the rest of what the window gave a page:
//
//   - the boot seed, which the preload read synchronously, is a data block the server wrote into the page;
//   - the three schemes the window served become routes of the server's origin (src/lib/hostAddresses.ts);
//   - a dropped file has no path in a browser, so its bytes go to the server (../droppedFiles.ts);
//   - the application menu's keys are bound on the page (./menuKeyBindings.ts), and its rows are drawn in it
//     (src/features/menuBar/);
//   - `localStorage` holds the preferences the server keeps (./keptStorage.ts);
//   - a link opened in the browser opens beside this tab, at the site's own address (src/lib/siteAddresses.ts);
//   - shortcuts follow the browser's computer, paths the server's (src/lib/clientPlatform.ts).
//
// src/main.tsx imports ./installBridge first, so all of it is in place before any other module of the page runs.
import { reportCallsInFlight } from '../../lib/restState';
import { definedFields, list, object, pathText } from '../../../shared/core/boundary';
import { buildBridge } from '../../../shared/ipc/bridgeTable';
import { parsePreferenceChange } from '../../../shared/ipc/keptPreferences';
import type { PreloadBridge } from '../../../shared/ipc/preloadApi';
import { decodeWire } from '../../../shared/ipc/wireCodec';
import { BOOT_ELEMENT_ID, PAGE_ROUTES, parseBootBlock } from '../../../shared/ipc/wireProtocol';
import type { BootBridge } from '../../lib/bootSeed';
import { declareBrowserClient, platformOfBrowser } from '../../lib/clientPlatform';
import { serveAddressesFrom } from '../../lib/hostAddresses';
import { raiseMenuCommandsWith } from '../../lib/menuRaise';
import { noteServerRestart, retryServerLinkWith, setServerLink } from '../../lib/serverLink';
import { ownSiteAddress, setSiteAddresses } from '../../lib/siteAddresses';
import { sendDroppedFilesWith } from '../droppedFiles';
import { createKeptStorage } from './keptStorage';
import { bindMenuKeys } from './menuKeyBindings';
import { createNativeEdits, documentEditTarget } from './nativeEdits';
import { createSocketTransport, type PageSocket, type SocketTransport } from './socketTransport';
import { uploadsTo } from './uploads';

// The page draws itself, which Electron's main photographs (./pageCaptures.ts): fetched with the first picture asked for.
const captures: Readonly<Record<string, (payload: unknown) => unknown>> = {
  'ai:screenshot': (payload) => import('./pageCaptures').then((module) => module.screenshot(payload)),
  'ai:record': (payload) => import('./pageCaptures').then((module) => module.record(payload)),
  'apps:canvasSnapshot': (payload) => import('./pageCaptures').then((module) => module.canvasSnapshot(payload)),
};

/** What goes to the server, and comes back, when preferences change. */
const preferenceChanges = object({ changes: list(parsePreferenceChange) });

/** What a browser's page gets in place of the preload's two globals. */
export interface BrowserBridge {
  readonly avb: PreloadBridge;
  readonly webstudioBoot: BootBridge;
}

/**
 * The bridge of a page that has none and holds the server's data block, with the page's keys, addresses and dropped
 * files set up for a browser. Undefined in Electron's window (the preload's bridge stands) and in a page that is
 * neither (a test's document), which goes on as it always did.
 */
export function browserBridge(page: Window): BrowserBridge | undefined {
  if (Reflect.get(page, 'avb') !== undefined) {
    return undefined;
  }
  const block = page.document.getElementById(BOOT_ELEMENT_ID);
  if (block === null) {
    return undefined;
  }
  const boot = parseBootBlock(decodeWire(block.textContent));
  const origin = page.location.origin;
  const edits = createNativeEdits(documentEditTarget(page.document, page.navigator.clipboard));
  const transport = createSocketTransport({
    dial: socketDialler(page),
    local: { ...edits.local, ...captures, ...(boot.client === 'tab' ? { 'shell:openExternal': (address: unknown) => openInBrowser(page, address) } : {}) },
    // Asked before each dial after a loss. A server that answers and does not know this browser's session has
    // signed it out: the answer is its page that says to open a new link.
    server: () =>
      fetch(`${origin}/`, { method: 'HEAD', cache: 'no-store' }).then(
        (answer) => (answer.ok ? 'ready' : 'refuses'),
        () => 'gone',
      ),
    wait: (delayMs) => new Promise((resolve) => page.setTimeout(resolve, delayMs)),
    onRefused: () => page.location.reload(),
    onRestarted: noteServerRestart,
    onReload: () => page.location.reload(),
    onSites: setSiteAddresses,
    onLink: (link) => {
      setServerLink(link);
      if (link === 'open') {
        kept?.flush();
      }
    },
  });
  retryServerLinkWith(transport.retry);
  reportCallsInFlight(transport.inFlight);
  const kept = keepStorage(page, boot.preferences, transport);
  const client = platformOfBrowser(page.navigator.platform);
  declareBrowserClient(client, boot.client);
  serveAddressesFrom(origin);
  sendDroppedFilesWith(uploadsTo(origin, (address, init) => fetch(address, init)));
  raiseMenuCommandsWith((command) => void transport.deliver(`menu:${command}`, undefined));
  bindMenuKeys(page, { platform: client, edits, raise: (command) => transport.deliver(`menu:${command}`, undefined) });
  return {
    avb: buildBridge(transport, { platform: boot.platform, getFilePath: () => undefined }),
    webstudioBoot: {
      seed: boot.seed,
      save: (text) => transport.report('boot:save', text),
      firstFrame: () => transport.report('boot:first-frame', undefined),
    },
  };
}

/**
 * Puts the server's preferences in the page's storage and keeps the two the same (./keptStorage.ts). A browser that
 * gives a page no storage at all has nothing to keep them in: the interface runs on its defaults, as it always did.
 */
function keepStorage(page: Window, preferences: Readonly<Record<string, string>>, transport: SocketTransport): { readonly flush: () => void } | undefined {
  let real: Storage;
  try {
    real = page.localStorage;
  } catch {
    return undefined;
  }
  const kept = createKeptStorage({
    real,
    kept: preferences,
    // Checked here rather than through the contract's table: a page that is going has no time to fetch it.
    send: (changes) => transport.invoke('preferences:keep', preferenceChanges({ changes: [...changes] })),
    schedule: (task, delayMs) => page.setTimeout(task, delayMs),
  });
  Object.defineProperty(page, 'localStorage', { configurable: true, enumerable: true, value: kept.storage });
  transport.on('preferences:changed', (payload) => {
    for (const { key, oldValue, newValue } of kept.receive(preferenceChanges(payload).changes)) {
      page.dispatchEvent(new StorageEvent('storage', { ...definedFields({ oldValue, newValue }), key, storageArea: real, url: page.location.href }));
    }
  });
  // The last moment a page that is closed, or put in the background for good, can still send.
  page.addEventListener('pagehide', kept.flush);
  return kept;
}

/**
 * Opens a web page beside this tab, in the browser the person is in. The previewed site opens at its own address: the
 * one the canvas frames it at is the server's proxy. Asked for in the press itself, before any wait, or the browser
 * would take the new tab for a pop-up.
 */
function openInBrowser(page: Window, address: unknown): { readonly ok: true } {
  // `noopener`: the page that opens has no hold on the editor.
  page.open(ownSiteAddress(pathText(address)), '_blank', 'noopener');
  return { ok: true };
}

/** Opens this page's sockets. Each says which page it is, so one that lost its line is given what it missed (pageChannels.ts). */
function socketDialler(page: Window): () => PageSocket {
  const address = new URL(PAGE_ROUTES.socket, page.location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  address.searchParams.set('page', page.crypto.randomUUID());
  return () => {
    const socket = openSocket(address);
    address.searchParams.set('again', '');
    return socket;
  };
}

function openSocket(address: URL): PageSocket {
  const socket = new WebSocket(address);
  // Binary frames carry the bytes of a call's payload or answer (shared/ipc/wireCodec.ts).
  socket.binaryType = 'arraybuffer';
  return {
    send: (frame) => socket.send(frame),
    listen: (listeners) => {
      socket.addEventListener('open', listeners.opened);
      socket.addEventListener('close', listeners.closed);
      socket.addEventListener('message', (event) => {
        const data: unknown = event.data;
        if (typeof data === 'string' || data instanceof ArrayBuffer) {
          listeners.message(data);
        }
      });
    },
  };
}
