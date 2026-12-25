// The channel registry: how calls reach the services and events leave them, whatever carries them. Electron's
// guarded `ipcMain` is one (electron/lib/ipcSenders.ts); the server's WebSocket connection is another
// (electron/http/). The services register on it once (electron/core/appServices.ts) and never learn which it is.
//
// Who may call is the registry's business, decided before a listener runs: Electron answers only its own window's
// top frame, the server only a page that holds the launch token. A listener therefore trusts the caller and
// parses only the payload (electron/lib/ipcRegistrar.ts).
import type { IpcEventSend } from '../../shared/ipc/ipcEvents';
import type { CaptureRect, CapturedImage } from './platformHost';

/**
 * The page that made a call, where the platform can reach into it: Electron's window, which can be photographed.
 * A page in a browser tab has no such side, and a handler that wanted a picture answers that it has none.
 */
interface CallerPage {
  capturePage(rect: CaptureRect, options: { stayHidden: boolean; stayAwake: boolean }): Promise<CapturedImage>;
  getZoomFactor(): number;
  once(event: 'destroyed', listener: () => void): unknown;
}

/** Who made a call. Electron's invoke event is one as it is. */
export interface ChannelCaller {
  readonly sender?: CallerPage | undefined;
}

export interface ChannelRegistry {
  /** Registers the answer to an invoke channel. The input is as it arrived: unparsed. */
  readonly handle: (channel: string, listener: (caller: ChannelCaller, input: unknown) => unknown) => void;
  /** Registers the listener of a one-way channel, which has no answer. */
  readonly on: (channel: string, listener: (caller: ChannelCaller, input: unknown) => void) => void;
  /** Pushes to every page that is listening (shared/ipc/ipcEvents.ts). */
  readonly send: IpcEventSend;
  /** Pushes to every page but the one whose call is being answered: news of what that page itself just did. */
  readonly sendToOthers: IpcEventSend;
}
