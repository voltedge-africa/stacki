// The channel registry over WebSockets (host/channelRegistry.ts): what Electron's guarded `ipcMain` is to the
// services under Electron, this is under the server. The services register on it once; every page that connects
// calls the same handlers and hears the same events (docs/plans/thin-client.md: one project, many clients).
//
// Who may connect is decided before a connection reaches this module (editorServer.ts: the request's Host, Origin
// and session). Here each message is decoded (shared/ipc/wireCodec.ts) and parsed (shared/ipc/wireProtocol.ts)
// before a handler sees it, and the handler's own parser reads the payload next (lib/ipcRegistrar.ts).
//
// Order: what the services send leaves in the order they sent it, results and events alike. Sending is
// synchronous unless `beforeSend` has something to wait for (the preview proxy opening a listener for a site that
// was just started, previewProxy.ts); then everything after waits its turn behind it.
import { AsyncLocalStorage } from 'node:async_hooks';
import { decodeWire, encodeWire, type WireTextRewrite } from '../../shared/ipc/wireCodec';
import type { IpcEventChannel, IpcEventPayloads } from '../../shared/ipc/ipcEvents';
import { parseClientMessage, type ServerMessage, type SiteAddresses } from '../../shared/ipc/wireProtocol';
import type { ChannelCaller, ChannelRegistry } from '../host/channelRegistry';
import type { AskablePage } from '../host/pageAsks';
import { CLOSE_CODES, type WebSocketConnection } from './webSocket';

type Listener = (caller: ChannelCaller, input: unknown) => unknown;

/** A page in a browser tab: the platform cannot reach into it, so it has no `sender` (host/channelRegistry.ts). */
const BROWSER_PAGE: ChannelCaller = {};

/**
 * How long what a page missed is kept for it. On one computer a connection drops for a moment or because the server
 * ended, and then this is gone too; a page that stays away longer starts over when it is back.
 */
const AWAY_MS_MAX = 60_000;

/** Who connects: what the page runs in, and the name it gives itself for as long as it is loaded. */
interface ConnectingPage {
  readonly client: PageClient;
  readonly name?: string;
  /** `again`: the page had a connection and lost it. */
  readonly visit?: 'first' | 'again';
}

/** What is held of one connected page. */
interface Peer extends ConnectingPage {
  readonly onGone: Set<() => void>;
}

export interface PageChannelOptions {
  /** Rewrites of the text values that cross: the preview proxy's addresses (addressTranslation.ts). */
  readonly toPage: WireTextRewrite;
  readonly toServer: WireTextRewrite;
  /** Called before each message is encoded. A promise is waited for, and every later message waits behind it. */
  readonly beforeSend: () => Promise<void> | undefined;
  /** The boot path's two reports, which are not channels of the registry (electron/boot/bootChannels.ts). */
  readonly onBootSave: (text: string) => void;
  readonly onFirstFrame: () => void;
  /** Told of each event sent to every page, whether or not one is connected. */
  readonly onEvent?: (channel: IpcEventChannel) => void;
  /** A question was put to the page and none is connected. */
  readonly onNoPage?: () => void;
  /** The number of connected pages changed. */
  readonly onPagesChanged: (pages: number) => void;
}

/** What a page runs in: a browser's tab, or the desktop shell's own window (localAccess.ts tells them apart). */
type PageClient = 'tab' | 'shell';

/** The page a question of the server's goes to (host/pageAsks.ts), and what it runs in. */
interface AskedPage extends AskablePage {
  readonly client: PageClient;
}

export interface PageChannels extends ChannelRegistry {
  /** A page's socket was accepted: its calls are answered and it hears every event from here on, after the ones it missed. */
  readonly connect: (connection: WebSocketConnection, page?: ConnectingPage) => void;
  /**
   * The page whose call is being answered, followed through every wait of its handler; else the page heard from last.
   * Undefined when no page is connected.
   */
  readonly askedPage: () => AskedPage | undefined;
  /** Tells every page which addresses the previewed sites really have (previewProxy.ts), now and as it connects. */
  readonly tellSites: (sites: SiteAddresses) => void;
  /** Tells every page to start over (PlatformPage.reload). */
  readonly reloadPages: () => void;
  readonly pages: () => number;
  /** Closes every connection: the server is stopping. */
  readonly close: () => void;
}

export function createPageChannels(options: PageChannelOptions): PageChannels {
  const handlers = new Map<string, Listener>();
  const receivers = new Map<string, Listener>();
  const connections = new Map<WebSocketConnection, Peer>();
  // The page whose call a handler is answering. Kept per call and not in a variable: calls overlap, and a handler that
  // waits is still answering its own page.
  const answering = new AsyncLocalStorage<WebSocketConnection>();
  // The events of pages whose connection dropped, by the page's name. Ends: a page's leave when it is back, and AWAY_MS_MAX
  // after it went.
  const away = new Map<string, { readonly missed: ServerMessage[]; readonly timer: NodeJS.Timeout }>();
  // The names of the pages this launch has held. Ends with the launch: one short name per page a person loaded.
  const known = new Set<string>();
  let heardLast: WebSocketConnection | undefined = undefined;
  let sites: SiteAddresses = [];
  let stopping: 'no' | 'yes' = 'no';
  // The tail of the messages waiting behind a `beforeSend` that had something to wait for; undefined when none is.
  let waiting: Promise<void> | undefined = undefined;

  /** Runs `write` now, or behind whatever is already waiting, so messages leave in the order they were posted. */
  const inOrder = (write: () => void): void => {
    const ready = options.beforeSend();
    if (waiting === undefined && ready === undefined) {
      write();
      return;
    }
    const turn: Promise<void> = (waiting ?? Promise.resolve())
      .then(() => ready)
      .then(write)
      .catch((error: unknown) => console.error('[server] a message could not be sent:', error))
      .finally(() => {
        if (waiting === turn) {
          waiting = undefined;
        }
      });
    waiting = turn;
  };
  // The sites' own addresses are what this one message is about, so it alone crosses unchanged.
  const encode = (message: ServerMessage): string | Uint8Array => (message.kind === 'sites' ? encodeWire(message) : encodeWire(message, options.toPage));
  const broadcast = (message: ServerMessage, except?: WebSocketConnection): void => {
    for (const { missed } of away.values()) {
      missed.push(message);
    }
    if (connections.size === 0) {
      return;
    }
    inOrder(() => {
      // Encoded once, whatever the number of pages.
      const frame = encode(message);
      for (const connection of connections.keys()) {
        if (connection !== except) {
          connection.send(frame);
        }
      }
    });
  };
  const askedPage = (): AskedPage | undefined => {
    const caller = answering.getStore();
    const connection = [caller, heardLast, [...connections.keys()].at(-1)].find((candidate) => candidate !== undefined && connections.has(candidate));
    const peer = connection === undefined ? undefined : connections.get(connection);
    if (connection === undefined || peer === undefined) {
      options.onNoPage?.();
      return undefined;
    }
    return {
      client: peer.client,
      ask: (question) => answer(connection, { kind: 'event', channel: 'host:ask', payload: question }),
      onGone: (listener) => {
        peer.onGone.add(listener);
        return () => {
          peer.onGone.delete(listener);
        };
      },
    };
  };
  const answer = (connection: WebSocketConnection, message: ServerMessage): void => {
    inOrder(() => {
      if (connections.has(connection)) {
        connection.send(encode(message));
      }
    });
  };

  const invoke = (connection: WebSocketConnection, id: number, channel: string, payload: unknown): void => {
    const handler = handlers.get(channel);
    if (handler === undefined) {
      // Electron's own words for a channel nobody registered: the renderer recognises a handler that is not there by them.
      answer(connection, { kind: 'result', id, ok: false, error: new Error(`No handler registered for '${channel}'`) });
      return;
    }
    // A handler may answer at once, later, or throw: all three become the one result of this call.
    Promise.resolve()
      .then(() => answering.run(connection, () => handler(BROWSER_PAGE, payload)))
      .then(
        (value) => answer(connection, { kind: 'result', id, ok: true, value }),
        (error: unknown) => answer(connection, { kind: 'result', id, ok: false, error: error instanceof Error ? error : new Error(String(error)) }),
      );
  };
  const receive = (connection: WebSocketConnection, data: string | Uint8Array): void => {
    let message: ReturnType<typeof parseClientMessage>;
    try {
      message = parseClientMessage(decodeWire(data, options.toServer));
    } catch (error: unknown) {
      // Not a message of ours: the page is not the editor, or is a version this server does not speak.
      console.warn('[server] closed a connection that sent what could not be read:', error instanceof Error ? error.message : String(error));
      connection.close(CLOSE_CODES.protocolError);
      return;
    }
    heardLast = connection;
    if (message.kind === 'invoke') {
      invoke(connection, message.id, message.channel, message.payload);
    } else if (message.channel === 'boot:save') {
      if (typeof message.payload === 'string') {
        options.onBootSave(message.payload);
      }
    } else if (message.channel === 'boot:first-frame') {
      options.onFirstFrame();
    } else {
      receivers.get(message.channel)?.(BROWSER_PAGE, message.payload);
    }
  };

  return {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    on: (channel, listener) => {
      receivers.set(channel, listener);
    },
    send: <K extends IpcEventChannel>(channel: K, payload: IpcEventPayloads[K]) => {
      options.onEvent?.(channel);
      broadcast({ kind: 'event', channel, payload });
    },
    sendToOthers: <K extends IpcEventChannel>(channel: K, payload: IpcEventPayloads[K]) => {
      options.onEvent?.(channel);
      broadcast({ kind: 'event', channel, payload }, answering.getStore());
    },
    askedPage,
    tellSites: (told) => {
      sites = told;
      broadcast({ kind: 'sites', sites });
    },
    connect: (connection, page = { client: 'tab' }) => {
      const peer: Peer = { ...page, onGone: new Set() };
      connections.set(connection, peer);
      options.onPagesChanged(connections.size);
      if (sites.length > 0) {
        answer(connection, { kind: 'sites', sites });
      }
      const held = page.name === undefined ? undefined : away.get(page.name);
      if (held !== undefined && page.name !== undefined) {
        clearTimeout(held.timer);
        away.delete(page.name);
        for (const message of held.missed) {
          answer(connection, message);
        }
      } else if (page.visit === 'again') {
        // A page this launch held and then lost for too long: what it missed is gone, so what it shows may no longer
        // be so, and it starts over. A page this launch never held had its connection with an earlier launch: nothing
        // was sent that it could have missed, and this server holds nothing of what it has open, which it is told.
        answer(connection, page.name !== undefined && !known.has(page.name) ? { kind: 'restarted' } : { kind: 'reload' });
      }
      if (page.name !== undefined) {
        known.add(page.name);
      }
      connection.listen({
        onMessage: (data) => receive(connection, data),
        onClose: () => {
          if (connections.delete(connection)) {
            const { name } = peer;
            if (name !== undefined && stopping === 'no') {
              const timer = setTimeout(() => away.delete(name), AWAY_MS_MAX);
              timer.unref();
              away.set(name, { missed: [], timer });
            }
            for (const listener of [...peer.onGone]) {
              listener();
            }
            options.onPagesChanged(connections.size);
          }
        },
      });
    },
    reloadPages: () => broadcast({ kind: 'reload' }),
    pages: () => connections.size,
    close: () => {
      stopping = 'yes';
      for (const connection of [...connections.keys()]) {
        connection.close(CLOSE_CODES.goingAway);
      }
    },
  };
}
