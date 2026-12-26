// The messages a page and the server exchange over their one WebSocket (docs/plans/thin-client.md): each is one
// value through the wire codec (shared/ipc/wireCodec.ts). They carry what Electron's IPC carried:
//
//   page -> server    invoke   a call on an invoke channel (shared/ipc/ipcPayloads.ts), answered by one `result`
//                     send     a one-way message: a keystroke, an acknowledgement, the boot path's two reports
//   server -> page    result   the answer to the `invoke` with the same id: its value, or the error it threw
//                     event    a push on a channel of the event registry (shared/ipc/ipcEvents.ts)
//                     sites    the real addresses of the sites the page frames through the preview proxy
//                     reload   start the page over: a project was closed, and nothing of it may stay in the page
//                     restarted  this server is another launch than the one the page last spoke to: what the page
//                                has open has to be opened on it again (src/lib/serverLink.ts)
//
// A decoded frame is untrusted until one of the two parsers here has read it: each side parses what it receives.
// Payloads and values stay `unknown`; the channel's own parser reads them next (the server before a handler runs,
// the renderer's bridge modules before use).
import { dictionary, list, object, record, text } from '../core/boundary';
import { isKeptPreference } from './keptPreferences';
import { SEND_CHANNELS, type SendChannel } from './bridgeTable';

/**
 * The boot path's one-way reports (electron/boot/bootChannels.ts), which are not methods of `window.avb`: a
 * snapshot's JSON text for the server to keep, and the report that the real first frame was painted.
 */
export const BOOT_SEND_CHANNELS = ['boot:save', 'boot:first-frame'] as const;
type BootSendChannel = (typeof BOOT_SEND_CHANNELS)[number];
type WireSendChannel = SendChannel | BootSendChannel;

export type ClientMessage =
  | { readonly kind: 'invoke'; readonly id: number; readonly channel: string; readonly payload: unknown }
  | { readonly kind: 'send'; readonly channel: WireSendChannel; readonly payload: unknown };

export type ServerMessage =
  | { readonly kind: 'result'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly kind: 'result'; readonly id: number; readonly ok: false; readonly error: Error }
  | { readonly kind: 'event'; readonly channel: string; readonly payload: unknown }
  /** Said without swapping addresses, which every other message has done to it (electron/http/previewProxy.ts). */
  | { readonly kind: 'sites'; readonly sites: SiteAddresses }
  /** What Electron did by reloading its window (PlatformPage.reload): every page of this server starts over. */
  | { readonly kind: 'reload' }
  /** The page kept its session across a restart of the server, which holds nothing of what the page has open. */
  | { readonly kind: 'restarted' };

/**
 * The previewed sites a page can frame: each by the origin the page knows it by (the preview proxy's) and the origin
 * its own server answers on, which is what a person is shown and what another browser is sent to.
 */
export type SiteAddresses = readonly { readonly framed: string; readonly own: string }[];

const parseSites = list(object({ framed: text, own: text }));

/** Where the page finds its socket and sends a dropped file, under the origin it was served from. */
export const PAGE_ROUTES = {
  socket: '/socket',
  upload: '/upload',
  microphone: '/microphone',
  signOut: '/session/end',
  /** The editor's resting page (electron/http/restRoute.ts), and the request it holds open until it is wanted back. */
  rest: '/rest',
  restWake: '/rest/wake',
} as const;

/** The editor's address as it comes back from resting: `?rest=<id>` names the record to take. */
export const REST_QUERY = 'rest';

/**
 * The id of the data block the server writes into the page before any script: what the page must know before its
 * first render and cannot ask for, since asking takes a turn of the socket.
 */
export const BOOT_ELEMENT_ID = 'webstudio-boot';

/** What the data block holds. */
export interface BootBlock {
  /** The first render's seed (src/lib/bootSeed.ts), untrusted until that file parses it. */
  readonly seed: unknown;
  /** The server's operating system, which `window.avb.platform` answers: paths are the server's. */
  readonly platform: NodeJS.Platform;
  /** What the page runs in: the desktop shell's own window, or a browser's tab. */
  readonly client: 'tab' | 'shell';
  /** The preferences the server keeps, put into the page's `localStorage` before anything reads it. */
  readonly preferences: Readonly<Record<string, string>>;
}

// Node's own list (`NodeJS.Platform`): a server runs on one of these.
const PLATFORMS = [
  'aix',
  'android',
  'cygwin',
  'darwin',
  'freebsd',
  'haiku',
  'linux',
  'netbsd',
  'openbsd',
  'sunos',
  'win32',
] as const satisfies readonly NodeJS.Platform[];

/** The decoded data block. Throws on anything else: a page without it cannot start. */
export function parseBootBlock(input: unknown): BootBlock {
  const fields = record(input);
  const platform = PLATFORMS.find((known) => known === fields['platform']);
  if (platform === undefined) {
    throw new Error('wire: the boot block names no platform');
  }
  const preferences = Object.entries(dictionary(text)(fields['preferences'])).filter(([key]) => isKeptPreference(key));
  return {
    seed: fields['seed'],
    platform,
    client: fields['client'] === 'shell' ? 'shell' : 'tab',
    preferences: Object.fromEntries(preferences),
  };
}

/** The path of the server's copy of a file the page sent (`PAGE_ROUTES.upload`). Throws on anything else. */
export function parseUploadReply(input: unknown): string {
  const path = record(input)['path'];
  if (typeof path !== 'string' || path === '') {
    throw new Error('wire: an upload answers the path of its copy');
  }
  return path;
}

/** What the page sent. Throws on anything else. */
export function parseClientMessage(input: unknown): ClientMessage {
  const fields = record(input);
  if (fields['kind'] === 'invoke') {
    return { kind: 'invoke', id: callId(fields['id']), channel: channelName(fields['channel']), payload: fields['payload'] };
  }
  if (fields['kind'] === 'send') {
    const channel = [...SEND_CHANNELS, ...BOOT_SEND_CHANNELS].find((known) => known === fields['channel']);
    if (channel === undefined) {
      throw new Error('wire: a page may not send on that channel');
    }
    return { kind: 'send', channel, payload: fields['payload'] };
  }
  throw new Error('wire: unknown message from the page');
}

/** What the server sent. Throws on anything else. */
export function parseServerMessage(input: unknown): ServerMessage {
  const fields = record(input);
  if (fields['kind'] === 'result') {
    const id = callId(fields['id']);
    if (fields['ok'] === true) {
      return { kind: 'result', id, ok: true, value: fields['value'] };
    }
    const error = fields['error'];
    // A handler may throw anything; what is not an error arrives as one that says what it was.
    return { kind: 'result', id, ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
  if (fields['kind'] === 'event') {
    return { kind: 'event', channel: channelName(fields['channel']), payload: fields['payload'] };
  }
  if (fields['kind'] === 'sites') {
    return { kind: 'sites', sites: parseSites(fields['sites']) };
  }
  if (fields['kind'] === 'reload') {
    return { kind: 'reload' };
  }
  if (fields['kind'] === 'restarted') {
    return { kind: 'restarted' };
  }
  throw new Error('wire: unknown message from the server');
}

function callId(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0) {
    throw new Error('wire: a call id is a whole number');
  }
  return input;
}

function channelName(input: unknown): string {
  // A channel name is one of ours, never user content: the longest is a few dozen characters.
  if (typeof input !== 'string' || input.length === 0 || input.length > 200) {
    throw new Error('wire: a channel is a short name');
  }
  return input;
}
