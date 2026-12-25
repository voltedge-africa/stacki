// What the server asks of a page, where the program around the services has no window of its own to ask in.
//
// Under Electron a handler shows the system's file picker, a notice or writes the clipboard itself. The headless server
// can do none of it: the person is in front of a page, in a browser. So the platform host (electron/host/pageAsks.ts)
// pushes the question to the page whose call needed it (`host:ask`), the page shows it (src/features/hostAsk/), and
// the answer comes back as a call (`host:answer`). With the desktop shell attached its native picker is used instead
// and nothing is asked here.
//
// A question carries an id of the server's choosing. The page answers each id once; an id the server does not wait for
// any more (another page answered, the call was given up) is said to be so and changes nothing.
import { boolean, count, list, object, optional, pathText, record, text, type Parsed } from '../core/boundary';
import { parsePreferenceChange } from './keptPreferences';
import { parseRestId, parseRestRecord, type RestRecord } from './restRecord';

const PICK_CHOICES = ['folder', 'file', 'files'] as const;

const NOTICE_TONES = ['info', 'warning', 'error'] as const;

function oneOf<const T extends readonly string[]>(known: T, what: string): (input: unknown) => T[number] {
  return (input) => {
    const found = known.find((value) => value === input);
    if (found === undefined) {
      throw new Error(`Expected ${what}`);
    }
    return found;
  };
}

/** Kinds of file a picker offers: a name in the person's language and the extensions, without their dot. */
const fileFilter = object({ name: text, extensions: list(text) });

const pickQuestion = object({
  id: text,
  title: text,
  /** What the button that takes the choice says; the page's own word when the caller has none. */
  buttonLabel: optional(text),
  /** The folder to start in. */
  startAt: optional(pathText),
  choose: oneOf(PICK_CHOICES, 'what a picker chooses'),
  filters: list(fileFilter),
});
const noticeQuestion = object({
  id: text,
  tone: oneOf(NOTICE_TONES, 'a notice’s tone'),
  title: text,
  message: text,
  detail: optional(text),
  /** The buttons, first the one Enter presses. */
  buttons: list(text),
  checkbox: optional(object({ label: text, checked: boolean })),
});

export type PickQuestion = Parsed<typeof pickQuestion>;
export type NoticeQuestion = Parsed<typeof noticeQuestion>;

export type HostAsk =
  | ({ readonly kind: 'pick' } & PickQuestion)
  | ({ readonly kind: 'notice' } & NoticeQuestion)
  /** Put this text on the clipboard: it is the browser's, on the person's computer. */
  | { readonly kind: 'copy'; readonly id: string; readonly text: string }
  /** Open this web page in a new tab of the person's own browser (a sign-in, a provider's page). */
  | { readonly kind: 'open'; readonly id: string; readonly url: string }
  /** The question is answered or given up: take it off the screen. */
  | { readonly kind: 'withdrawn'; readonly id: string };

/** A question as it arrives in the page. Throws on anything else. */
export function parseHostAsk(input: unknown): HostAsk {
  const fields = record(input);
  switch (fields['kind']) {
    case 'pick':
      return { kind: 'pick', ...pickQuestion(fields) };
    case 'notice': {
      const notice = noticeQuestion(fields);
      if (notice.buttons.length === 0) {
        throw new Error('Expected a notice with a button to close it');
      }
      return { kind: 'notice', ...notice };
    }
    case 'copy':
      return { kind: 'copy', id: text(fields['id']), text: text(fields['text']) };
    case 'open':
      return { kind: 'open', id: text(fields['id']), url: pathText(fields['url']) };
    case 'withdrawn':
      return { kind: 'withdrawn', id: text(fields['id']) };
    default:
      throw new Error('Expected a question of the server’s');
  }
}

export type HostAnswer =
  /** The chosen files or folder, as paths on the server's computer. */
  | { readonly kind: 'paths'; readonly paths: readonly string[] }
  | { readonly kind: 'notice'; readonly button: number; readonly checked: boolean }
  | { readonly kind: 'copied' }
  | { readonly kind: 'opened' }
  /** Closed without a choice. */
  | { readonly kind: 'dismissed' }
  /** The page could not do it (the browser refused the clipboard). */
  | { readonly kind: 'failed'; readonly message: string };

function parseHostAnswer(input: unknown): HostAnswer {
  const fields = record(input);
  switch (fields['kind']) {
    case 'paths': {
      const paths = list(pathText)(fields['paths']);
      if (paths.length === 0) {
        throw new Error('Expected a choice of at least one path');
      }
      return { kind: 'paths', paths };
    }
    case 'notice':
      return { kind: 'notice', button: count(fields['button']), checked: boolean(fields['checked']) };
    case 'copied':
      return { kind: 'copied' };
    case 'opened':
      return { kind: 'opened' };
    case 'dismissed':
      return { kind: 'dismissed' };
    case 'failed':
      return { kind: 'failed', message: text(fields['message']) };
    default:
      throw new Error('Expected an answer to a question of the server’s');
  }
}

// ---------------------------------------------------------------------------
// The folder browser: the page's half draws it (src/features/folderBrowser/), these are what it asks the server.
// ---------------------------------------------------------------------------

const FOLDER_SHOWS = ['folders', 'everything'] as const;
const HIDDEN_CHOICES = ['left-out', 'included'] as const;
const ENTRY_KINDS = ['folder', 'file', 'other', 'missing'] as const;
const PLACE_KINDS = ['home', 'root', 'volume', 'drive', 'documents', 'desktop', 'downloads'] as const;
const FOLDER_FAILURES = ['not-absolute', 'missing', 'not-a-folder', 'not-allowed', 'bad-cursor', 'unreadable', 'exists', 'bad-name', 'unavailable'] as const;
export type FolderFailure = (typeof FOLDER_FAILURES)[number];

const folderEntry = object({
  name: text,
  path: pathText,
  /** What it is, or for a link what it leads to; `missing` for a link that leads nowhere. */
  kind: oneOf(ENTRY_KINDS, 'a kind of entry'),
  link: oneOf(['link', 'direct'] as const, 'whether it is a link'),
  visibility: oneOf(['shown', 'hidden'] as const, 'whether it is hidden'),
  details: optional(object({ sizeBytes: count, modifiedMs: (input: unknown) => Math.max(0, Math.round(finite(input))) })),
});
export type FolderEntry = Parsed<typeof folderEntry>;

const folderPage = object({
  folder: pathText,
  parent: optional(pathText),
  entries: list(folderEntry),
  /** Every entry that matches, on all pages. */
  entryCount: count,
  /** Given back for the next page; absent on the last. */
  cursor: optional(text),
});
export type FolderPage = Parsed<typeof folderPage>;

const folderPlace = object({ kind: oneOf(PLACE_KINDS, 'a kind of place'), path: pathText, label: optional(text) });
export type FolderPlace = Parsed<typeof folderPlace>;

export type FolderResult<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly reason: FolderFailure };

function folderResult<Value>(parse: (input: unknown) => Value): (input: unknown) => FolderResult<Value> {
  return (input) => {
    const fields = record(input);
    return boolean(fields['ok']) ? { ok: true, value: parse(fields['value']) } : { ok: false, reason: oneOf(FOLDER_FAILURES, 'a reason')(fields['reason']) };
  };
}

export const parseFolderPageReply = folderResult(folderPage);
export const parseFolderPlacesReply = folderResult(list(folderPlace));
export const parseFolderPathReply = folderResult(pathText);
export const parseFolderFoundReply = folderResult(optional(pathText));

function finite(input: unknown): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    throw new Error('Expected a finite number');
  }
  return input;
}

/** What a command of the window or the program does; which ones a page can ask for depends on what is around it. */
const HOST_COMMANDS = ['minimize', 'maximize', 'fullScreen', 'closeWindow', 'openInBrowser', 'quit'] as const;
export type HostCommand = (typeof HOST_COMMANDS)[number];

/** One name directly inside a dropped folder, by which the server recognises the folder on its own disk. */
const droppedEntry = object({ name: text, kind: oneOf(['folder', 'file'] as const, 'a file or a folder') });

export const HOST_ASK_PAYLOADS = {
  'host:answer': (input: unknown) => {
    const fields = record(input);
    return { id: text(fields['id']), answer: parseHostAnswer(fields['answer']) };
  },
  /** A window or program command from the in-app menu, for what a page cannot do itself. */
  'host:command': object({ command: oneOf(HOST_COMMANDS, 'a window command') }),
  /** Text for the system's clipboard, when the page's browser refused to put it there. */
  'host:copy': object({ text }),
  'folders:list': object({
    folder: pathText,
    cursor: optional(text),
    show: oneOf(FOLDER_SHOWS, 'what to list'),
    hidden: oneOf(HIDDEN_CHOICES, 'what to do with hidden entries'),
  }),
  'folders:places': (input: unknown): undefined => {
    if (input !== undefined) {
      throw new Error('Expected no payload');
    }
    return undefined;
  },
  'folders:create': object({ parent: pathText, name: text }),
  /** A folder dropped on the page, looked for on the server's own disk by its name and what is directly in it. */
  'folders:find': object({ name: text, entries: list(droppedEntry) }),
  /** A folder the page sent, moved out of the uploads into `parent`, under its own name. */
  'folders:keep': object({ uploaded: pathText, parent: pathText }),
  /** The project file a file the page sent is a copy of, when it is one: the chat's attachments name project files. */
  'folders:projectFile': object({ projectPath: pathText, uploaded: pathText }),
  /** Copies the page sent that nobody reads any more. */
  'folders:release': object({ uploaded: list(pathText) }),
  /** Preferences the page changed, for the server to keep (shared/ipc/keptPreferences.ts). */
  'preferences:keep': object({ changes: list(parsePreferenceChange) }),
  /** The editor's page is about to be let go: its record is kept, and a fresh page process is asked for where one can be. */
  'rest:keep': (input: unknown) => {
    const fields = record(input);
    return { id: parseRestId(fields['id']), record: parseRestRecord(fields['record']) };
  },
  /** The page that replaced it takes the record, once. */
  'rest:take': object({ id: parseRestId }),
} as const;

export interface HostAskResults {
  /** Whether the question was still open; false when another page answered it first. */
  readonly 'host:answer': { readonly taken: boolean };
  readonly 'host:command': { readonly done: boolean };
  readonly 'host:copy': { readonly done: boolean };
  readonly 'folders:list': FolderResult<FolderPage>;
  readonly 'folders:places': FolderResult<readonly FolderPlace[]>;
  readonly 'folders:create': FolderResult<string>;
  readonly 'folders:find': FolderResult<string | undefined>;
  readonly 'folders:keep': FolderResult<string>;
  readonly 'folders:projectFile': FolderResult<string | undefined>;
  readonly 'folders:release': { readonly ok: true };
  readonly 'preferences:keep': { readonly saved: boolean };
  /** `fresh`: the shell is loading the resting page in a new process. `page`: the page goes there itself. */
  readonly 'rest:keep': { readonly by: 'fresh' | 'page' };
  readonly 'rest:take': { readonly record: RestRecord | undefined };
}
