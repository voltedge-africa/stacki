// The messages a page and the server exchange over their one WebSocket (docs/plans/thin-client.md): each is one
// value through the wire codec (shared/ipc/wireCodec.ts). They carry what Electron's IPC carried:
//
//   page -> server    invoke   a call on an invoke channel (shared/ipc/ipcPayloads.ts), answered by one `result`
//                     send     a one-way message: a keystroke, an acknowledgement, the boot path's two reports
//   server -> page    result   the answer to the `invoke` with the same id: its value, or the error it threw
//                     event    a push on a channel of the event registry (shared/ipc/ipcEvents.ts)
//                     previews where each of the project's local servers can be framed from (see PreviewRoute)
//
// A decoded frame is untrusted until one of the two parsers here has read it: each side parses what it receives.
// Payloads and values stay `unknown`; the channel's own parser reads them next (the server before a handler runs,
// the renderer's bridge modules before use).
import { record } from '../core/boundary';
import { toArray } from '../core/record';
import { SEND_CHANNELS, type SendChannel } from './bridgeTable';

/**
 * The boot path's one-way reports (electron/boot/bootChannels.ts), which are not methods of `window.avb`: a
 * snapshot's JSON text for the server to keep, and the report that the real first frame was painted.
 */
export const BOOT_SEND_CHANNELS = ['boot:save', 'boot:first-frame'] as const;
type BootSendChannel = (typeof BOOT_SEND_CHANNELS)[number];
type WireSendChannel = SendChannel | BootSendChannel;

/**
 * Where a page may frame one of the project's local servers from. The site's own server refuses to be framed by
 * another origin's page, and the canvas's in-frame script is not in what it serves; the server's preview proxy
 * answers both, on a port of its own per site so the site and the editor never share an origin. The renderer
 * keeps the site's real address everywhere and maps it only where it sets a frame's address.
 */
interface PreviewRoute {
  /** The origin the site's own server listens on: `http://127.0.0.1:4321`. */
  readonly upstream: string;
  /** The origin of the proxy in front of it. */
  readonly proxy: string;
}

export type ClientMessage =
  | { readonly kind: 'invoke'; readonly id: number; readonly channel: string; readonly payload: unknown }
  | { readonly kind: 'send'; readonly channel: WireSendChannel; readonly payload: unknown };

export type ServerMessage =
  | { readonly kind: 'result'; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly kind: 'result'; readonly id: number; readonly ok: false; readonly error: Error }
  | { readonly kind: 'event'; readonly channel: string; readonly payload: unknown }
  | { readonly kind: 'previews'; readonly routes: readonly PreviewRoute[] };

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
  if (fields['kind'] === 'previews') {
    const routes = toArray(fields['routes']);
    if (routes === undefined) {
      throw new Error('wire: preview routes are a list');
    }
    return { kind: 'previews', routes: routes.map(parsePreviewRoute) };
  }
  throw new Error('wire: unknown message from the server');
}

function parsePreviewRoute(input: unknown): PreviewRoute {
  const fields = record(input);
  return { upstream: originOf(fields['upstream']), proxy: originOf(fields['proxy']) };
}

/** An `http://host:port` origin and nothing more: a route never carries a path, a query or credentials. */
function originOf(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('wire: an origin is text');
  }
  const url = new URL(input);
  if (url.protocol !== 'http:' || url.origin !== input) {
    throw new Error('wire: a preview route is a plain http origin');
  }
  return input;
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
