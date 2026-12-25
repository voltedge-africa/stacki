// The event registry: every channel the server pushes to the page, with the parser of its payload. It is to pushes
// what shared/ipc/ipcPayloads.ts is to calls: the one list, from which the channel names and payload types are
// derived. `send` on the server side is typed against it (`IpcEventSend`), so a push on a channel that is not
// here, or with a payload of another shape, does not compile; the bridge table (shared/ipc/bridgeTable.ts) may
// only subscribe to channels that are here.
//
// The page still parses what it receives: the bridge hands a subscriber `unknown`, and the renderer's bridge
// modules run these same parsers (or their own, for the few declared beside their feature) before use. The
// parsers here are that boundary's contract, and the tests hold each to the payloads the server really sends.
import { boolean, count, list, object, optional, pathText, record, text, type Parsed } from '../core/boundary';
import { parseAstroFileChanges } from '../properties/astroFileChanges';
import { parseAppFoldersChange } from '../properties/appFolders';
import { parseAppShareProgress } from '../properties/appPublish';
import { parseAppId } from '../properties/apps';
import { parseAppStorageChange } from '../properties/appStorage';
import { parseMcpAuthPush } from '../properties/mcp';
import { parseDownloadProgress } from '../properties/voice/dictationModel';
import { parseAiEventsPush, parseAiStatusPush, parseSetupState } from './aiChat';
import { parseDeepLinkMessage } from './deepLinkChannel';
import { parseDependencyStateNotice } from './dependencyInstall';
import { parseDevProjectChange } from './devServerControl';
import { parseDevRestartNotice } from './devRestart';
import { parseFilesChanged } from './fileExplorer';
import { parseFolderOpenChoice } from './folderOpen';
import { parseHostAsk } from './hostAsks';
import { parsePreferenceChange } from './keptPreferences';
import { parsePreviewFailure } from './previewFailure';
import { parseStudioInstallProgress } from './studioProgress';
import { parseUpdateEvent } from './updateState';

/** What a signal carries: nothing. Senders pass `undefined`, or an empty record as older call sites do. */
type SignalPayload = Readonly<Record<string, never>> | undefined;

/** A signal's payload: nothing is read from it, so whatever arrived is dropped. */
function signal(_input: unknown): SignalPayload {
  return undefined;
}

/** A process's exit code, when it had one: any integer, since a signal's is negative on some systems. */
function exitCode(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input)) {
    throw new Error('Expected an exit code');
  }
  return input;
}

/** How a dev server ended: its code when the process had one, and the end of its log. Both fields are always present. */
function parseDevExit(input: unknown): { readonly code: number | undefined; readonly log: string } {
  const value = record(input);
  return { code: optional(exitCode)(value['code']), log: text(value['log']) };
}

/** A line for the busy cover, or `message: undefined` to clear it. */
function parseProgress(input: unknown): { readonly message: string | undefined } {
  return { message: optional(text)(record(input)['message']) };
}

/** The files a watcher saw change, and the Astro files that came or went (shared/properties/astroFileChanges.ts). */
function parseFsChanged(input: unknown) {
  const value = record(input);
  const files = list(pathText)(value['files']);
  return value['astroChanges'] === undefined ? { files } : { files, astroChanges: parseAstroFileChanges(value['astroChanges']) };
}

/**
 * The commands the application menu sends, as `menu:<name>`. Electron's native menu sends them from its items
 * (electron/app/applicationMenu.ts); a page with no native menu sends them to itself from its own key bindings
 * (src/app/menuKeys.ts). `sound` is not an item: it tells the page the sound preference changed, and carries it.
 */
export const MENU_EVENT_NAMES = [
  'settings',
  'openProject',
  'closeProject',
  'undo',
  'redo',
  'copy',
  'paste',
  'copySelection',
  'insert',
  'restartPreview',
  'refreshPreview',
  'sound',
] as const;
export type MenuEventName = (typeof MENU_EVENT_NAMES)[number];

/** Whether `name` is a menu command: a page's `onMenu` and a server's `send` both check with it. */
export function isMenuEventName(name: string): name is MenuEventName {
  return MENU_EVENT_NAMES.some((known) => known === name);
}

export const IPC_EVENTS = {
  'ai:agentStatus': parseAiStatusPush,
  'ai:events': parseAiEventsPush,
  'ai:mcpAuthState': parseMcpAuthPush,
  'ai:setupState': parseSetupState,
  'apps:authChanged': object({ id: parseAppId }),
  'apps:foldersChanged': parseAppFoldersChange,
  'apps:personChanged': signal,
  'apps:shareProgress': parseAppShareProgress,
  'apps:storageChanged': parseAppStorageChange,
  'assets:changed': signal,
  'cms:changed': signal,
  'create:log': text,
  'css:changed': signal,
  'deepLink:message': parseDeepLinkMessage,
  'deps:state': parseDependencyStateNotice,
  'dev:exit': parseDevExit,
  'dev:log': text,
  'dev:preview-failed': parsePreviewFailure,
  'dev:projectChange': parseDevProjectChange,
  'dev:restart': parseDevRestartNotice,
  'dictation:progress': parseDownloadProgress,
  'emdash:installLog': text,
  'files:changed': parseFilesChanged,
  'files:closeRequested': signal,
  'fs:changed': parseFsChanged,
  'host:ask': parseHostAsk,
  'instructions:changed': object({ files: list(pathText) }),
  'page:maybe-changed': object({ external: boolean }),
  'preferences:changed': object({ changes: list(parsePreferenceChange) }),
  progress: parseProgress,
  'project:folderOpened': parseFolderOpenChoice,
  'studio:progress': parseStudioInstallProgress,
  'terminal:data': object({ id: text, data: text, at: count }),
  'terminal:exit': object({ id: text, exitCode: count }),
  'terminal:process': object({ id: text, name: text }),
  'terminal:title': object({ id: text, title: text }),
  'update:state': parseUpdateEvent,
  'menu:settings': signal,
  'menu:openProject': signal,
  'menu:closeProject': signal,
  'menu:undo': signal,
  'menu:redo': signal,
  'menu:copy': signal,
  'menu:paste': signal,
  'menu:copySelection': signal,
  'menu:insert': signal,
  'menu:restartPreview': signal,
  'menu:refreshPreview': signal,
  'menu:sound': boolean,
} as const satisfies Readonly<Record<string, (input: unknown) => unknown>> & Readonly<Record<`menu:${MenuEventName}`, (input: unknown) => unknown>>;

export type IpcEventChannel = keyof typeof IPC_EVENTS;
export type IpcEventPayloads = { readonly [K in IpcEventChannel]: Parsed<(typeof IPC_EVENTS)[K]> };

/**
 * Pushes to the page, when one is listening: the type of every `send` on the server side. A plain two-argument
 * function, so a test's recorder of `(channel: string, payload: unknown)` still fits where one is asked for.
 */
export type IpcEventSend = <K extends IpcEventChannel>(channel: K, payload: IpcEventPayloads[K]) => void;

/** Whether `channel` is one the server pushes on. */
export function isIpcEventChannel(channel: string): channel is IpcEventChannel {
  return Object.hasOwn(IPC_EVENTS, channel);
}

/** The payload of `channel`, parsed. Throws when it is not what the channel carries. */
export function parseIpcEvent<K extends IpcEventChannel>(channel: K, input: unknown): IpcEventPayloads[K] {
  // The channel indexes the same map IpcEventPayloads is derived from; this assertion keeps that key correlation,
  // as parseIpcPayload's does (shared/ipc/ipcPayloads.ts).
  return IPC_EVENTS[channel](input) as IpcEventPayloads[K];
}
