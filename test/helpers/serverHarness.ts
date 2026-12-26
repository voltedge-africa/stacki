// The editor's services as the headless server runs them (electron/core/appServices.ts), with no window, no
// listener and no Electron, for suites that call handlers by channel. It replaces mainHarness.ts, which ran the
// Electron entry (main.js) under a stand-in `electron` module.
//
// The services get a PlatformHost made for a suite (`suiteHost` below): real data folders under the suite's own
// `userData`, a secret seal held in memory, a bin that deletes and records what it was given, dialogs that answer
// what the suite scripted, links that are recorded instead of opened, and the real helper-process runner. Nothing
// reaches the person's settings, keyring, desktop or browser.
//
// Calls go through the wire codec both ways (shared/ipc/wireCodec.ts): the payload is encoded and decoded before
// the handler sees it, and so are the result, a thrown error and every event the services send. So a value that
// would not survive the server's WebSocket (a function, a value that contains itself) fails here, in a handler
// suite, rather than in a browser.
import fs from 'node:fs';
import path from 'node:path';
import { createAppServices, type AppServices } from '#dist/electron/core/appServices.js';
import type { ChannelCaller, ChannelRegistry } from '#dist/electron/host/channelRegistry.js';
import type { OpenDialogOptions, OpenDialogResult, PlatformHost, PlatformPage } from '#dist/electron/host/platformHost.js';
import { nodeUtility } from '#dist/electron/host/node/utilityFork.js';
import { decodeWire, encodeWire } from '#dist/shared/ipc/wireCodec.js';

type Listener = (caller: ChannelCaller, input: unknown) => unknown;

/** One event the services sent, as a page would have received it. */
export interface SentEvent {
  readonly channel: string;
  readonly payload: unknown;
}

/** What the suite's host was asked to do that leaves the process: each is recorded, none is done. */
export interface HostCalls {
  /** Paths given to the bin, in order. Each was deleted. */
  readonly trashed: readonly string[];
  /** Addresses the services asked to open in the person's browser. */
  readonly opened: readonly string[];
  /** Paths the services asked to show in the file manager. */
  readonly shown: readonly string[];
  /** Text the services put on the clipboard. */
  readonly copied: readonly string[];
  /** The file pickers the services showed, with their options. */
  readonly pickers: readonly OpenDialogOptions[];
  /** The notices the services showed, by message. */
  readonly notices: readonly string[];
  /** Times the services asked the page to start over. */
  readonly reloads: number;
}

export interface ServerHarnessOptions {
  /**
   * The answers the file picker gives, one per showing, in order; once they are used up it answers "cancelled", as a
   * person who closed it would. A path list is a choice.
   */
  readonly pickerAnswers?: readonly (readonly string[])[];
  /** The button each notice is answered with, in order; once used up, the first button. */
  readonly noticeAnswers?: readonly number[];
  /** Whether secrets can be sealed. `none` is a computer with no keyring and no key file: the stores keep nothing. */
  readonly secrets?: 'sealed' | 'none';
}

export interface ServerHarness {
  /** Every invoke channel the services registered, by name. */
  readonly handlers: ReadonlyMap<string, Listener>;
  /** Calls a channel as a page would: payload and result cross the wire codec. Rejects with the handler's error, as decoded. */
  readonly invoke: (channel: string, input?: unknown) => Promise<unknown>;
  /** Posts on a one-way channel (`terminal:input`, `ai:ack`) as a page would. */
  readonly post: (channel: string, input?: unknown) => void;
  /** Calls one of the services' own members by name: the steps a program around them takes (core/appServices.ts). */
  readonly call: (name: ServiceName, ...args: readonly unknown[]) => unknown;
  readonly services: AppServices;
  /** The events sent so far, oldest first. */
  readonly events: () => readonly SentEvent[];
  /** What the host was asked to do so far. */
  readonly calls: () => HostCalls;
  /**
   * Stops every watcher, server and agent the services started, and starts stopping their child processes, which is
   * bounded and ends in SIGKILL (lib/processRunner.ts). Synchronous, as a suite's clean-up step is; `stopped` is the
   * promise of the children's end, for a suite that waits for it.
   */
  readonly dispose: () => void;
  readonly stopped: () => Promise<void>;
}

/** The services' members that are functions: what `call` may name. */
type ServiceName = {
  readonly [Name in keyof AppServices]: AppServices[Name] extends (...args: never[]) => unknown ? Name : never;
}[keyof AppServices];

/** Builds the services over `userData`, which the suite owns and removes. */
export function serverHarness(userData: string, options: ServerHarnessOptions = {}): ServerHarness {
  fs.mkdirSync(userData, { recursive: true });
  const registry = recordingRegistry(undefined);
  const host = suiteHost(userData, options, undefined);
  const services = createAppServices(host.platform, registry);
  let children: Promise<void> | undefined = undefined;
  return {
    handlers: registry.handlers,
    invoke: registry.invoke,
    post: registry.post,
    call: (name, ...args) => {
      const member: unknown = services[name];
      if (typeof member !== 'function') {
        throw new Error(`Not a service step: ${name}`);
      }
      const result: unknown = Reflect.apply(member, services, args);
      return result;
    },
    services,
    events: registry.events,
    calls: host.calls,
    dispose: () => {
      services.stopForQuit();
      children ??= services.stopChildren();
    },
    stopped: () => children ?? Promise.resolve(),
  };
}

/** A channel registry that keeps what is registered on it and what is sent, and calls its handlers as a page would. */
export interface RecordingRegistry extends ChannelRegistry {
  readonly handlers: ReadonlyMap<string, Listener>;
  readonly invoke: (channel: string, input?: unknown) => Promise<unknown>;
  readonly post: (channel: string, input?: unknown) => void;
  readonly events: () => readonly SentEvent[];
}

/**
 * The registry the services register on. With `pages` (the server's WebSocket channels) every registration and event
 * goes on to them too, so a browser and the suite call the same handlers and hear the same events.
 */
export function recordingRegistry(pages: ChannelRegistry | undefined): RecordingRegistry {
  const handlers = new Map<string, Listener>();
  const receivers = new Map<string, Listener>();
  const sent: SentEvent[] = [];
  return {
    handlers,
    handle: (channel, listener) => {
      handlers.set(channel, listener);
      pages?.handle(channel, listener);
    },
    on: (channel, listener) => {
      receivers.set(channel, listener);
      pages?.on(channel, listener);
    },
    // Encoded as the server encodes an event for a page that is connected: a payload that cannot cross throws here, in
    // the service that sent it.
    send: (channel, payload) => {
      sent.push({ channel, payload: crossWire(payload) });
      pages?.send(channel, payload);
    },
    // To every page but the one whose call is being answered: a suite that calls a channel itself is no page.
    sendToOthers: (channel, payload) => {
      sent.push({ channel, payload: crossWire(payload) });
      pages?.sendToOthers(channel, payload);
    },
    invoke: async (channel, input) => {
      const handler = handlers.get(channel);
      if (handler === undefined) {
        throw new Error(`Missing handler: ${channel}`);
      }
      const payload = crossWire(input);
      let result: unknown;
      try {
        result = await handler(BROWSER_PAGE, payload);
      } catch (error: unknown) {
        throw crossWireError(error);
      }
      return crossWire(result);
    },
    post: (channel, input) => {
      const receiver = receivers.get(channel);
      if (receiver === undefined) {
        throw new Error(`Missing receiver: ${channel}`);
      }
      receiver(BROWSER_PAGE, crossWire(input));
    },
    events: () => [...sent],
  };
}

/** A page in a browser tab, as the server's channels give it (electron/http/pageChannels.ts): nothing to reach into. */
const BROWSER_PAGE: ChannelCaller = {};

/** A value as the other side of the WebSocket receives it. */
function crossWire(value: unknown): unknown {
  return decodeWire(encodeWire(value));
}

/** A thrown value as the page receives it: the server sends it as an Error (pageChannels.ts). */
function crossWireError(thrown: unknown): Error {
  const decoded = crossWire(thrown instanceof Error ? thrown : new Error(String(thrown)));
  if (!(decoded instanceof Error)) {
    throw new Error('serverHarness: the codec returns an error as an Error');
  }
  return decoded;
}

interface Recorded {
  readonly trashed: string[];
  readonly opened: string[];
  readonly shown: string[];
  readonly copied: string[];
  readonly pickers: OpenDialogOptions[];
  readonly notices: string[];
  /** When each reload was asked for, on this process's clock. */
  readonly reloads: number[];
}

function recorder(): Recorded {
  return { trashed: [], opened: [], shown: [], copied: [], pickers: [], notices: [], reloads: [] };
}

/** No page at all: what a handler suite's services tell a page goes nowhere. */
const NO_PAGE: PlatformPage = {
  isForeground: () => true,
  reload: () => undefined,
  reloadKeepsProject: () => true,
  bringForward: () => undefined,
  ensureShown: () => undefined,
  edit: () => undefined,
  refreshChrome: () => undefined,
  closeAfterSettle: () => undefined,
  keepOpen: () => undefined,
};

// Marks the in-memory seal's bytes, so a value that was never sealed is refused as a real seal would refuse it.
const SEAL_PREFIX = 'suite-sealed:';

/** The suite's PlatformHost, and what it was asked to do. `page` is the platform's page: none, or the server's tabs. */
export function suiteHost(
  userData: string,
  options: ServerHarnessOptions,
  page: PlatformPage | undefined,
): { readonly platform: PlatformHost; readonly calls: () => HostCalls } {
  const recorded = recorder();
  const calls = (): HostCalls => ({
    reloads: recorded.reloads.length,
    trashed: [...recorded.trashed],
    opened: [...recorded.opened],
    shown: [...recorded.shown],
    copied: [...recorded.copied],
    pickers: [...recorded.pickers],
    notices: [...recorded.notices],
  });
  return { platform: suitePlatform(userData, options, recorded, page), calls };
}

function suitePlatform(userData: string, options: ServerHarnessOptions, recorded: Recorded, page: PlatformPage | undefined): PlatformHost {
  const pickerAnswers = [...(options.pickerAnswers ?? [])];
  const noticeAnswers = [...(options.noticeAnswers ?? [])];
  const sealing = (options.secrets ?? 'sealed') === 'sealed';
  const quitListeners: (() => void)[] = [];
  const home = path.join(userData, 'home');
  return {
    build: { kind: 'development', appPath: path.resolve('.') },
    version: () => '0.1.48',
    paths: { userData: () => userData, home: () => home, documents: () => path.join(home, 'Documents') },
    systemLanguages: () => ['en-US'],
    secrets: {
      available: () => sealing,
      strong: () => sealing,
      encrypt: (text) => Buffer.from(`${SEAL_PREFIX}${text}`, 'utf8'),
      decrypt: (data) => {
        const text = data.toString('utf8');
        if (!text.startsWith(SEAL_PREFIX)) {
          throw new Error('serverHarness: these bytes were not sealed here');
        }
        return text.slice(SEAL_PREFIX.length);
      },
    },
    shell: {
      trashItem: async (target) => {
        recorded.trashed.push(target);
        fs.rmSync(target, { recursive: true, force: true });
      },
      showItemInFolder: (target) => {
        recorded.shown.push(target);
      },
      openExternal: async (url) => {
        recorded.opened.push(url);
      },
      noteRecentProject: () => undefined,
      freshPage: () => Promise.resolve({ ok: false, error: { kind: 'unsupported' } }),
    },
    clipboard: {
      writeText: async (text) => {
        recorded.copied.push(text);
      },
    },
    dialogs: {
      showOpenDialog: async (picker): Promise<OpenDialogResult> => {
        recorded.pickers.push(picker);
        const answer = pickerAnswers.shift();
        return answer === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [...answer] };
      },
      showMessageBox: async (notice) => {
        recorded.notices.push(notice.message);
        return { response: noticeAnswers.shift() ?? 0, checkboxChecked: false };
      },
    },
    utility: nodeUtility,
    // No browser engine: a project's picture and an audit's measurements are what a platform without one answers.
    capture: {},
    page: {
      ...(page ?? NO_PAGE),
      reload: () => {
        recorded.reloads.push(performance.now());
        page?.reload();
      },
    },
    lifecycle: { onWillQuit: (listener) => quitListeners.push(listener) },
    microphone: () => ({
      platform: process.platform,
      appName: 'Webstudio',
      mediaAccessStatus: () => 'granted',
      askForAccess: async () => true,
      openExternal: async (url) => {
        recorded.opened.push(url);
      },
    }),
    updates: { current: () => ({ kind: 'idle' }), act: () => undefined },
  };
}
