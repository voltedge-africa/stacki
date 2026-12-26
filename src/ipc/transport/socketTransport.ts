// `window.avb`'s transport in a browser tab: every call, send and pushed event over the page's one WebSocket to the
// server (electron/http/pageChannels.ts), in the messages of shared/ipc/wireProtocol.ts.
//
// When the socket closes, every call still waiting fails with a sentence that says so, and a call made before the
// socket is back fails at once: nothing is queued for a server that may never return. The transport then dials
// again, less and less often, and when a socket opens the page simply goes on: the server sends every event to
// every page it holds, so nothing has to be subscribed again. A server that was started again still knows this
// page's session (electron/http/sessionSecret.ts) and takes its socket, but holds nothing of what the page has
// open: it says so (`onRestarted`), and the page opens its project on it again without starting over. A server
// that does not know the session (the person signed out, or the secret is gone) is said too (`onRefused`): the
// page starts over, which shows the person what to do.
//
// Plain TypeScript, not an Effect (AGENTS.md §18): this is the socket's own callbacks at the page's edge, and what
// it hands the bridge is the promise per call that Electron's `ipcRenderer.invoke` handed it.
import type { BridgeTransport } from '../../../shared/ipc/bridgeTable';
import { decodeWire, encodeWire, type WireFrame } from '../../../shared/ipc/wireCodec';
import { parseServerMessage, type BOOT_SEND_CHANNELS, type ClientMessage, type SiteAddresses } from '../../../shared/ipc/wireProtocol';

/** The page's end of its socket, as little of `WebSocket` as the transport needs, so a test can stand in for it. */
export interface PageSocket {
  readonly send: (frame: WireFrame) => void;
  readonly listen: (listeners: PageSocketListeners) => void;
}

export interface PageSocketListeners {
  readonly opened: () => void;
  readonly message: (frame: string | ArrayBuffer) => void;
  readonly closed: () => void;
}

/** What the server says when asked, between two dials: nothing at all, that it serves this page, or that it does not know it. */
export type ServerAnswer = 'gone' | 'ready' | 'refuses';

export interface SocketTransportOptions {
  /** Opens a socket to the server: once at the start, and again after each loss. */
  readonly dial: () => PageSocket;
  /**
   * Channels the page answers itself, because what they ask for is the browser's own to do: the editing commands on
   * the focused field (./nativeEdits.ts). A call on one never reaches the server.
   */
  readonly local: Readonly<Record<string, (payload: unknown) => unknown>>;
  /** Asks the server, before a dial after a loss, whether a socket would be taken. */
  readonly server: () => Promise<ServerAnswer>;
  /** Resolves after `delayMs`: the pause before the server is asked again. */
  readonly wait: (delayMs: number) => Promise<void>;
  /** The server answers and does not know this page's session. Nothing is dialled after this. */
  readonly onRefused: () => void;
  /** The server that took the socket is another launch than the one this page spoke to before. */
  readonly onRestarted: () => void;
  /** The server asked every page to start over (a project was closed). */
  readonly onReload: () => void;
  /** The previewed sites' own addresses (src/lib/siteAddresses.ts). */
  readonly onSites: (sites: SiteAddresses) => void;
  /** The server is reached, or was lost: what the "connection lost" notice shows. */
  readonly onLink: (link: 'open' | 'lost') => void;
}

export interface SocketTransport extends BridgeTransport {
  /** The boot path's two one-way reports, which are not methods of `window.avb` (src/lib/bootSeed.ts). */
  readonly report: (channel: (typeof BOOT_SEND_CHANNELS)[number], payload: unknown) => void;
  /** Hands `payload` to this page's listeners of `channel`, as a push from the server would, and says whether any listened. */
  readonly deliver: (channel: string, payload: unknown) => 'heard' | 'unheard';
  /** Asks for a lost server now, and starts the pauses between tries over: the person pressed "Try again". */
  readonly retry: () => void;
  /** The channels of the calls sent and not yet answered. */
  readonly inFlight: () => readonly string[];
}

/** What a call fails with once the server is gone: the sentence a toast shows. */
const CONNECTION_LOST = 'Webstudio lost its connection to this page. Try again in a moment; if it stays this way, start Webstudio again.'; // i18n-ignore: an error's own text, as every channel failure's is; the catalogue is not reachable without the server.

type Link = 'opening' | 'open' | 'lost';

interface PendingCall {
  readonly channel: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export function createSocketTransport(options: SocketTransportOptions): SocketTransport {
  let link: Link = 'opening';
  let socket: PageSocket | undefined;
  let nextId = 0;
  // The pause before the next question to a lost server: a quarter second, doubling to five, back to the start
  // once a socket opens.
  let retryDelayMs = RETRY_FIRST_MS;
  // Ends: a call leaves when its answer arrives, and every call leaves when the socket closes.
  const pending = new Map<number, PendingCall>();
  // What was asked before the first socket opened, in order. Ends: sent on open, dropped on close.
  let waiting: ClientMessage[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  // Ends the pause before the next question; does nothing while none is waited for.
  let askNow: () => void = () => undefined;

  const post = (message: ClientMessage): void => {
    if (link === 'open') {
      socket?.send(encodeWire(message));
    } else if (link === 'opening') {
      waiting.push(message);
    }
    // Lost: a one-way message has nobody to go to, as a send to a closed window never had.
  };

  const deliver = (channel: string, payload: unknown): 'heard' | 'unheard' => {
    const heard = listeners.get(channel);
    if (heard === undefined || heard.size === 0) {
      return 'unheard';
    }
    // A copy: a listener may unsubscribe itself, or another, while it runs.
    for (const listener of [...heard]) {
      listener(payload);
    }
    return 'heard';
  };

  const receive = (frame: string | ArrayBuffer): void => {
    const message = parseServerMessage(decodeWire(frame));
    if (message.kind === 'event') {
      deliver(message.channel, message.payload);
    } else if (message.kind === 'reload') {
      options.onReload();
    } else if (message.kind === 'restarted') {
      options.onRestarted();
    } else if (message.kind === 'sites') {
      options.onSites(message.sites);
    } else {
      const call = pending.get(message.id);
      // An answer nobody waits for (its call failed when an earlier socket closed) is handed to nobody.
      if (call !== undefined) {
        pending.delete(message.id);
        if (message.ok) {
          call.resolve(message.value);
        } else {
          call.reject(message.error);
        }
      }
    }
  };

  // Asks the server until it answers. Ends when it takes a socket again or refuses this page. Why it has no last
  // try: the person starts the server again when they choose to, and a tab left open overnight should still come
  // back; each round is one timer and one request.
  const dialAgain = async (): Promise<void> => {
    let answer: ServerAnswer = 'gone';
    while (answer === 'gone') {
      const asked = new Promise<void>((resolve) => {
        askNow = resolve;
      });
      await Promise.race([options.wait(retryDelayMs), asked]);
      retryDelayMs = Math.min(retryDelayMs * 2, RETRY_LONGEST_MS);
      answer = await options.server();
    }
    if (answer === 'refuses') {
      options.onRefused();
    } else {
      dial();
    }
  };

  const dial = (): void => {
    const dialled = options.dial();
    socket = dialled;
    link = 'opening';
    dialled.listen({
      opened: () => {
        if (socket !== dialled || link !== 'opening') {
          return;
        }
        link = 'open';
        retryDelayMs = RETRY_FIRST_MS;
        options.onLink('open');
        const queued = waiting;
        waiting = [];
        for (const message of queued) {
          dialled.send(encodeWire(message));
        }
      },
      message: (frame) => {
        if (socket === dialled) {
          receive(frame);
        }
      },
      closed: () => {
        if (socket !== dialled || link === 'lost') {
          return;
        }
        link = 'lost';
        waiting = [];
        const unanswered = [...pending.values()];
        pending.clear();
        for (const call of unanswered) {
          call.reject(new Error(CONNECTION_LOST));
        }
        options.onLink('lost');
        void dialAgain();
      },
    });
  };
  dial();

  return {
    invoke: (channel, payload) => {
      const local = options.local[channel];
      if (local !== undefined) {
        return Promise.resolve(local(payload));
      }
      if (link === 'lost') {
        return Promise.reject(new Error(CONNECTION_LOST));
      }
      const id = nextId;
      nextId += 1;
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { channel, resolve, reject });
        post({ kind: 'invoke', id, channel, payload });
      });
    },
    send: (channel, payload) => post({ kind: 'send', channel, payload }),
    report: (channel, payload) => post({ kind: 'send', channel, payload }),
    on: (channel, listener) => {
      const heard = listeners.get(channel) ?? new Set();
      listeners.set(channel, heard);
      heard.add(listener);
      return () => {
        heard.delete(listener);
      };
    },
    deliver,
    inFlight: () => [...pending.values()].map((call) => call.channel),
    retry: () => {
      retryDelayMs = RETRY_FIRST_MS;
      askNow();
    },
  };
}

const RETRY_FIRST_MS = 250;
const RETRY_LONGEST_MS = 5_000;
