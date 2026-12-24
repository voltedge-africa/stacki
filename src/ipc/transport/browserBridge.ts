// `window.avb` for a page a browser loaded from the server, where no preload made one (docs/plans/thin-client.md).
//
// Electron's preload builds the bridge over its IPC before the page's first script. A page served over HTTP has no
// preload, so this file builds the same bridge, from the same table (shared/ipc/bridgeTable.ts), over the page's
// WebSocket, and stands in for the rest of what the window gave a page:
//
//   - the boot seed, which the preload read synchronously, is a data block the server wrote into the page;
//   - the three schemes the window served become routes of the server's origin (src/lib/hostAddresses.ts);
//   - a dropped file has no path in a browser, so its bytes go to the server (../droppedFiles.ts);
//   - the application menu's keys are bound on the page (./menuKeyBindings.ts);
//   - shortcuts follow the browser's computer, paths the server's (src/lib/clientPlatform.ts).
//
// src/main.tsx imports ./installBridge first, so all of it is in place before any other module of the page runs.
import { buildBridge } from '../../../shared/ipc/bridgeTable';
import type { PreloadBridge } from '../../../shared/ipc/preloadApi';
import { decodeWire } from '../../../shared/ipc/wireCodec';
import { BOOT_ELEMENT_ID, PAGE_ROUTES, parseBootBlock, parseUploadReply } from '../../../shared/ipc/wireProtocol';
import type { BootBridge } from '../../lib/bootSeed';
import { declareBrowserClient, platformOfBrowser } from '../../lib/clientPlatform';
import { serveAddressesFrom } from '../../lib/hostAddresses';
import { sendDroppedFilesWith } from '../droppedFiles';
import { bindMenuKeys } from './menuKeyBindings';
import { createNativeEdits, documentEditTarget } from './nativeEdits';
import { createSocketTransport, type PageSocket } from './socketTransport';

/** What a browser's page gets in place of the preload's two globals. */
export interface BrowserBridge {
  readonly avb: PreloadBridge;
  readonly stackiBoot: BootBridge;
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
    dial: () => openSocket(page),
    local: edits.local,
    // Asked before each dial after a loss. A server that answers and does not know this browser's session is
    // another launch: the answer is its page that says to open the new link.
    server: () =>
      fetch(`${origin}/`, { method: 'HEAD', cache: 'no-store' }).then(
        (answer) => (answer.ok ? 'ready' : 'refuses'),
        () => 'gone',
      ),
    wait: (delayMs) => new Promise((resolve) => page.setTimeout(resolve, delayMs)),
    onRefused: () => page.location.reload(),
    onReload: () => page.location.reload(),
  });
  const client = platformOfBrowser(page.navigator.platform);
  declareBrowserClient(client);
  serveAddressesFrom(origin);
  sendDroppedFilesWith(async (file) => {
    // The body is the file itself, streamed by the browser: a dropped video is as large as it is.
    const answer = await fetch(`${origin}${PAGE_ROUTES.upload}?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    if (!answer.ok) {
      throw new Error(`Stacki could not take the file ${file.name} (${String(answer.status)}).`); // i18n-ignore: an error's own text, shown as every channel failure's is.
    }
    const reply: unknown = await answer.json();
    return parseUploadReply(reply);
  });
  bindMenuKeys(page, { platform: client, edits, raise: (command) => transport.deliver(`menu:${command}`, undefined) });
  return {
    avb: buildBridge(transport, { platform: boot.platform, getFilePath: () => undefined }),
    stackiBoot: {
      seed: boot.seed,
      save: (text) => transport.report('boot:save', text),
      firstFrame: () => transport.report('boot:first-frame', undefined),
    },
  };
}

function openSocket(page: Window): PageSocket {
  const address = new URL(PAGE_ROUTES.socket, page.location.href);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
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
