// What the launcher and the server say to each other. Three messages, each one line of JSON or one small body:
//
//   server → launcher   the ready line, on the server's standard output, once it can answer requests
//   launcher → server   the shell address, on the server's standard input, once the window has been started
//   launcher → server   `POST /shell/open`, for the folder or link of this launch and of every later one
//   launcher → server   `POST /shell/link`, for `webstudio connect`: answered with a sign-in link for one more browser
//
// The launcher ends after the second and third, so nothing here is a conversation.

import { parseProcessReference, type ProcessReference } from './processes.ts';
import { isRecord, parseJson } from './shellResult.ts';
import { parseWindowState, type WindowState } from './windowState.ts';

/** The server's route for `LaunchRequest`s; `Authorization: Bearer <handOffToken>` proves the caller read the lock file. */
export const HAND_OFF_ROUTE = '/shell/open';

/** The server's route that answers `{"url":…}`, a sign-in link that works once; the same proof as `HAND_OFF_ROUTE`. */
export const LINK_ROUTE = '/shell/link';

const READY_TYPE = 'webstudio-ready';
const FIRST_FRAME_TYPE = 'webstudio-first-frame';
const SHELL_TYPE = 'webstudio-shell';

export interface ServerReady {
  /** Where the window goes, with the one-time token the server's cookie sign-in takes. */
  readonly url: string;
  /** What a later launch proves itself with. Not the one-time token: this one is used many times. */
  readonly handOffToken: string;
}

export interface ShellAddress {
  /** Neutralino's port on 127.0.0.1. Its access token is not sent: the bridge takes it from Neutralino itself. */
  readonly port: number;
  readonly shell: ProcessReference;
  /** The user data folder, which holds the lock file and the window's state. */
  readonly dataFolder: string;
  readonly window: WindowState;
  /** The command that launches Webstudio, for "restart to update". */
  readonly launcher: readonly string[];
}

/** What a launch was asked to open. The server decides what a link means; the launcher only carries it. */
export type LaunchRequest =
  /** Webstudio was started with nothing to open: bring the window to the front. */
  { readonly kind: 'focus' } | { readonly kind: 'folder'; readonly folder: string } | { readonly kind: 'link'; readonly link: string };

export function formatReadyLine(ready: ServerReady): string {
  return `${JSON.stringify({ type: READY_TYPE, ...ready })}\n`;
}

/** The ready line, or undefined for any other line the server prints. */
export function parseReadyLine(line: string): ServerReady | undefined {
  const input = parseJson(line);
  if (!isRecord(input) || input['type'] !== READY_TYPE) {
    return undefined;
  }
  const { url, handOffToken } = input;
  if (typeof url !== 'string' || typeof handOffToken !== 'string' || handOffToken.length === 0) {
    return undefined;
  }
  return isLoopbackUrl(url) ? { url, handOffToken } : undefined;
}

/**
 * The sign-in link of a `LINK_ROUTE` answer, or undefined when it is none. It names the server as the server names
 * itself: loopback, or the name other computers open it by. Whoever opens it says whether that is the server it asked.
 */
export function parseLinkAnswer(body: string): string | undefined {
  const input = parseJson(body);
  if (!isRecord(input) || typeof input['url'] !== 'string') {
    return undefined;
  }
  const url = URL.parse(input['url']);
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : undefined;
}

/**
 * The line the server prints each time a page says it has drawn its first real frame. Nobody waits for it: it is in
 * the log for a person reading it and for the measurement of how long a launch takes (scripts/reports/resourceReport.mts).
 */
export function formatFirstFrameLine(): string {
  return `${JSON.stringify({ type: FIRST_FRAME_TYPE })}\n`;
}

export function isFirstFrameLine(line: string): boolean {
  const input = parseJson(line);
  return isRecord(input) && input['type'] === FIRST_FRAME_TYPE;
}

/** The window shows only a server on this computer, whatever a ready line or a lock file says. */
export function isLoopbackUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1';
}

export function formatShellAddress(address: ShellAddress): string {
  return `${JSON.stringify({ type: SHELL_TYPE, ...address })}\n`;
}

export function parseShellAddress(line: string): ShellAddress | undefined {
  const input = parseJson(line);
  if (!isRecord(input) || input['type'] !== SHELL_TYPE) {
    return undefined;
  }
  const { port, dataFolder, launcher } = input;
  const shell = parseProcessReference(input['shell']);
  const window = parseWindowState(input['window']);
  if (typeof port !== 'number' || typeof dataFolder !== 'string' || shell === undefined || window === undefined || !isTextList(launcher)) {
    return undefined;
  }
  return Number.isSafeInteger(port) ? { port, shell, dataFolder, window, launcher } : undefined;
}

export function parseLaunchRequest(body: string): LaunchRequest | undefined {
  const input = parseJson(body);
  if (!isRecord(input)) {
    return undefined;
  }
  switch (input['kind']) {
    case 'focus':
      return { kind: 'focus' };
    case 'folder':
      return typeof input['folder'] === 'string' ? { kind: 'folder', folder: input['folder'] } : undefined;
    case 'link':
      return typeof input['link'] === 'string' ? { kind: 'link', link: input['link'] } : undefined;
    default:
      return undefined;
  }
}

export function isTextList(input: unknown): input is readonly string[] {
  return Array.isArray(input) && input.every((entry) => typeof entry === 'string');
}
