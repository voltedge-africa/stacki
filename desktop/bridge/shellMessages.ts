// Parsers for what Neutralino sends (AGENTS.md §2). Its WebSocket carries two shapes: a reply, `{ id, method, data }`
// where `data` holds `returnValue` or `error`, and an event, `{ event, data }`.

import { failure, isRecord, parseJson, success, type ShellResult } from './shellResult.ts';

export interface TrayItem {
  readonly id: string;
  readonly text: string;
}

export type ShellEvent =
  /** The person clicked the window's close button. Nothing has closed yet: answer with `quit()`, or leave it open. */
  | { readonly kind: 'closeRequested' }
  | { readonly kind: 'focus' }
  | { readonly kind: 'blur' }
  | { readonly kind: 'fullScreen'; readonly state: 'on' | 'off' }
  | { readonly kind: 'maximized' }
  | { readonly kind: 'minimized' }
  | { readonly kind: 'restored' }
  /** The page asked for a new window (`target="_blank"`, `window.open`). The shell opens none; the server decides. */
  | { readonly kind: 'openRequested'; readonly url: string }
  | { readonly kind: 'trayItem'; readonly id: string }
  /** The window has gone, by whatever cause. The last event there is. */
  | { readonly kind: 'gone' };

export type ShellMessage =
  | { readonly kind: 'reply'; readonly id: string; readonly result: ShellResult<unknown> }
  | { readonly kind: 'event'; readonly event: ShellEvent }
  /** Something this client has no use for, such as Neutralino's own connection events. */
  | { readonly kind: 'other' };

const OTHER = { kind: 'other' } as const;

/** The access token in Neutralino's globals script, or undefined when it was already handed to somebody else. */
export function parseAccessToken(globalsScript: string): string | undefined {
  const token = /\bNL_TOKEN='([\w.-]+)'/.exec(globalsScript)?.[1];
  // The part after the dot is the connect token; a token without one opens no socket.
  return token?.includes('.') === true ? token : undefined;
}

export function parseShellMessage(text: string): ShellMessage {
  const message = parseJson(text);
  if (!isRecord(message)) {
    return OTHER;
  }
  if (typeof message['id'] === 'string') {
    return { kind: 'reply', id: message['id'], result: parseReply(message['data']) };
  }
  if (typeof message['event'] === 'string') {
    const event = parseEvent(message['event'], message['data']);
    return event === undefined ? OTHER : { kind: 'event', event };
  }
  return OTHER;
}

function parseReply(data: unknown): ShellResult<unknown> {
  if (!isRecord(data)) {
    return failure({ kind: 'invalid', message: 'the reply holds no data' });
  }
  const error = data['error'];
  if (isRecord(error)) {
    return failure({ kind: 'refused', code: String(error['code']), message: String(error['message']) });
  }
  return success(data['returnValue']);
}

function parseEvent(name: string, data: unknown): ShellEvent | undefined {
  switch (name) {
    case 'windowClose':
      return { kind: 'closeRequested' };
    case 'windowFocus':
      return { kind: 'focus' };
    case 'windowBlur':
      return { kind: 'blur' };
    case 'windowFullScreenEnter':
      return { kind: 'fullScreen', state: 'on' };
    case 'windowFullScreenExit':
      return { kind: 'fullScreen', state: 'off' };
    case 'windowMaximize':
      return { kind: 'maximized' };
    case 'windowMinimize':
      return { kind: 'minimized' };
    case 'windowRestore':
      return { kind: 'restored' };
    case 'newWindowRequest':
      return typeof data === 'string' ? { kind: 'openRequested', url: data } : undefined;
    case 'trayMenuItemClicked':
      return isRecord(data) && typeof data['id'] === 'string' ? { kind: 'trayItem', id: data['id'] } : undefined;
    default:
      return undefined;
  }
}
