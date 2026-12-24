// Choosing a folder or a file when no desktop shell is attached to show the system's own dialog: the server's half of
// a browser the app draws itself. It lists one folder a page at a time (`listFolderPage`) and names the places to
// start from (`pickerPlaces`). The other half, the dialog, is the interface's.
//
// Any size of folder works. A page is what the caller asks for and carries a cursor to the next one; the folder is read
// and sorted once, in slices that let the server answer others meanwhile, and only the entries of a page are measured.
//
// The cursor is the last entry's place in the order, not a number of entries to skip. A folder that changes between
// two pages, or a server that restarted, then still continues where the person was, with nothing shown twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert } from '../../../shared/core/assert';
import { record, text } from '../../../shared/core/boundary';
import { err, ok, type Result } from '../../../shared/core/result';
import { powerShellCommand, runCommand, type RunCommand } from './command';
import { mountedVolumes, type PickerPlace } from './volumes';

export type { PickerPlace } from './volumes';

type PickerKind = 'folder' | 'file' | 'other';

export interface PickerEntry {
  readonly name: string;
  readonly path: string;
  /** What it is, or for a link what it leads to; `missing` for a link that leads nowhere. */
  readonly kind: PickerKind | 'missing';
  readonly link: 'link' | 'direct';
  readonly visibility: 'shown' | 'hidden';
  /** Undefined together when the system will not say: an entry the person may see in the folder but not look at. */
  readonly details: { readonly sizeBytes: number; readonly modifiedMs: number } | undefined;
}

export interface PickerPage {
  /** The folder listed, as an absolute path without links resolved, so "up" goes where the person came from. */
  readonly folder: string;
  /** Undefined at the top of a drive. */
  readonly parent: string | undefined;
  readonly entries: readonly PickerEntry[];
  /** Every entry that matches, on all pages. */
  readonly entryCount: number;
  /** Given back in the next request for the next page. Undefined on the last one. */
  readonly cursor: string | undefined;
}

export type PickerFailure = 'not-absolute' | 'missing' | 'not-a-folder' | 'not-allowed' | 'bad-cursor' | 'unreadable';

export interface PickerRequest {
  readonly folder: string;
  readonly cursor?: string;
  /** Entries on a page. */
  readonly pageSize?: number;
  /** `folders` leaves files out, for choosing a project. */
  readonly show?: 'folders' | 'everything';
  readonly hidden?: 'left-out' | 'included';
}

export interface PickerHost {
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
  readonly run: RunCommand;
}

const LIMITS = {
  /** A page when the caller names no size: more than any dialog shows at once. */
  pageSizeDefault: 500,
  /** Entries looked at together: Node reads the disk on four threads, and more only queue. */
  togetherMax: 64,
  /** Entries sorted before others get a turn: about 2 ms. */
  sliceSize: 2_048,
  /** How long a sorted folder is kept for its next page. It is the one thing held, and only while someone is paging. */
  keptMs: 30_000,
  commandMs: 10_000,
} as const satisfies Record<string, number>;

const thisComputer = (): PickerHost => ({ platform: process.platform, environment: process.env, homeDirectory: os.homedir(), run: runCommand });

// ───────────────────────────── One page ─────────────────────────────

export async function listFolderPage(request: PickerRequest, host: PickerHost = thisComputer()): Promise<Result<PickerPage, PickerFailure>> {
  if (!path.isAbsolute(request.folder)) {
    return err('not-absolute');
  }
  const pageSize = request.pageSize ?? LIMITS.pageSizeDefault;
  assert(Number.isSafeInteger(pageSize), 'nativeDialogs: a page holds a whole number of entries');
  assert(pageSize > 0, 'nativeDialogs: a page holds something');
  const after = request.cursor === undefined ? undefined : parseCursor(request.cursor);
  if (request.cursor !== undefined && after === undefined) {
    return err('bad-cursor');
  }
  const folder = path.resolve(request.folder);
  const scope: Scope = { folder, show: request.show ?? 'everything', hidden: request.hidden ?? 'left-out' };
  try {
    const listing = await sortedListing(scope, host, after === undefined ? 'fresh' : 'kept');
    const first = after === undefined ? 0 : placeAfter(listing, after);
    const page = listing.slice(first, first + pageSize);
    const last = page.at(-1);
    const isLast = first + page.length >= listing.length;
    if (isLast) {
      forgetKept();
    }
    const above = path.dirname(folder);
    return ok({
      folder,
      parent: above === folder ? undefined : above,
      entries: await inBatches(page, (found) => describe(folder, found)),
      entryCount: listing.length,
      cursor: isLast || last === undefined ? undefined : cursorAt(last),
    });
  } catch (error: unknown) {
    return err(failureOf(error));
  }
}

function failureOf(error: unknown): PickerFailure {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'ENOENT':
      return 'missing';
    case 'ENOTDIR':
      return 'not-a-folder';
    case 'EACCES':
    case 'EPERM':
      return 'not-allowed';
    case undefined:
      throw error;
    default:
      return 'unreadable';
  }
}

/** An entry as the folder itself names it, with what a link leads to. Kept small: there may be millions. */
interface Found {
  readonly name: string;
  readonly kind: PickerEntry['kind'];
  readonly link: PickerEntry['link'];
  readonly visibility: PickerEntry['visibility'];
}

async function describe(folder: string, found: Found): Promise<PickerEntry> {
  const full = path.join(folder, found.name);
  let details: PickerEntry['details'];
  try {
    const stats = await (found.kind === 'missing' ? fs.promises.lstat(full) : fs.promises.stat(full));
    details = { sizeBytes: stats.size, modifiedMs: stats.mtimeMs };
  } catch {
    details = undefined;
  }
  return { ...found, path: full, details };
}

async function inBatches<Input, Output>(inputs: readonly Input[], convert: (input: Input) => Promise<Output>): Promise<readonly Output[]> {
  const outputs: Output[] = [];
  for (let start = 0; start < inputs.length; start += LIMITS.togetherMax) {
    outputs.push(...(await Promise.all(inputs.slice(start, start + LIMITS.togetherMax).map(convert))));
  }
  return outputs;
}

// ───────────────────────────── Reading a folder ─────────────────────────────

interface Scope {
  readonly folder: string;
  readonly show: 'folders' | 'everything';
  readonly hidden: 'left-out' | 'included';
}

// The last folder that had more pages to give.
let kept: { readonly key: string; readonly listing: readonly Found[]; readonly timer: ReturnType<typeof setTimeout> } | undefined;

function forgetKept(): void {
  clearTimeout(kept?.timer);
  kept = undefined;
}

// A first page reads the folder as it is now. Later pages use the reading the first one made, while it is kept.
async function sortedListing(scope: Scope, host: PickerHost, reading: 'fresh' | 'kept'): Promise<readonly Found[]> {
  const key = JSON.stringify(scope);
  const listing = reading === 'kept' && kept?.key === key ? kept.listing : await sorted(await readFolder(scope, host));
  forgetKept();
  const timer = setTimeout(forgetKept, LIMITS.keptMs);
  // Only a cache: it does not keep a server that wants to end from ending. (Bun's timers have `unref` too.)
  timer.unref();
  kept = { key, listing, timer };
  return listing;
}

async function readFolder(scope: Scope, host: PickerHost): Promise<readonly Found[]> {
  const hiddenNames = host.platform === 'win32' ? await windowsHiddenNames(scope.folder, host) : undefined;
  const found: Found[] = [];
  const unknown: Found[] = [];
  // One entry at a time and not `readdir`, which for a million would hold the server while it builds them all.
  for await (const entry of await fs.promises.opendir(scope.folder, { bufferSize: 1_024 })) {
    const visibility = entry.name.startsWith('.') || hiddenNames?.has(entry.name) === true ? 'hidden' : 'shown';
    if (visibility === 'hidden' && scope.hidden === 'left-out') {
      continue;
    }
    if (entry.isDirectory()) {
      found.push({ name: entry.name, kind: 'folder', link: 'direct', visibility });
    } else if (entry.isSymbolicLink()) {
      unknown.push({ name: entry.name, kind: 'missing', link: 'link', visibility });
    } else if (scope.show === 'everything') {
      found.push({ name: entry.name, kind: entry.isFile() ? 'file' : 'other', link: 'direct', visibility });
    }
  }
  const links = await inBatches(unknown, async (link): Promise<Found> => ({ ...link, kind: await targetKind(path.join(scope.folder, link.name)) }));
  for (const link of links) {
    if (scope.show === 'everything' || link.kind === 'folder') {
      found.push(link);
    }
  }
  return found;
}

async function targetKind(link: string): Promise<PickerEntry['kind']> {
  try {
    const stats = await fs.promises.stat(link);
    return stats.isDirectory() ? 'folder' : stats.isFile() ? 'file' : 'other';
  } catch {
    return 'missing';
  }
}

// Windows marks a file hidden with an attribute that Node does not report, so `dir` is asked. It lists the folder it
// is started in: no path is written into the command, where `%` and `&` would mean something.
async function windowsHiddenNames(folder: string, host: PickerHost): Promise<ReadonlySet<string>> {
  // cmd.exe cannot start in a network folder and would list another one instead.
  if (folder.startsWith('\\\\')) {
    return new Set();
  }
  const system = host.environment['SystemRoot'] ?? 'C:\\Windows';
  const listed = await host.run({
    command: `${system}\\System32\\cmd.exe`,
    args: ['/d', '/u', '/c', 'dir', '/a:h', '/b'],
    workingDirectory: folder,
    outputEncoding: 'utf16le',
    timeoutMs: LIMITS.commandMs,
  });
  // It exits 1 when nothing is hidden. A failure only means hidden files are shown.
  return new Set(listed.ok ? listed.value.stdout.split('\r\n').filter((name) => name !== '') : []);
}

// ───────────────────────────── The order ─────────────────────────────

const NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

type Placed = Pick<Found, 'kind' | 'name'>;

/** Folders first, then by name as people read them (`page 2` before `page 10`); the exact name settles a tie. */
function compare(left: Placed, right: Placed): number {
  const folders = Number(right.kind === 'folder') - Number(left.kind === 'folder');
  if (folders !== 0) {
    return folders;
  }
  const names = NAMES.compare(left.name, right.name);
  if (names !== 0) {
    return names;
  }
  return left.name < right.name ? -1 : Number(left.name > right.name);
}

const othersTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

// A merge sort that pauses: `Array.sort` on a million names would hold the server for seconds.
async function sorted(entries: readonly Found[]): Promise<readonly Found[]> {
  let runs: Found[][] = [];
  for (let start = 0; start < entries.length; start += LIMITS.sliceSize) {
    runs.push(entries.slice(start, start + LIMITS.sliceSize).sort(compare));
    await othersTurn();
  }
  while (runs.length > 1) {
    const merged: Found[][] = [];
    for (let index = 0; index < runs.length; index += 2) {
      merged.push(await merge(runs[index] ?? [], runs[index + 1] ?? []));
    }
    runs = merged;
  }
  return runs[0] ?? [];
}

async function merge(left: readonly Found[], right: readonly Found[]): Promise<Found[]> {
  const merged: Found[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex + rightIndex < left.length + right.length) {
    const nextLeft = left[leftIndex];
    const nextRight = right[rightIndex];
    if (nextLeft !== undefined && (nextRight === undefined || compare(nextLeft, nextRight) <= 0)) {
      merged.push(nextLeft);
      leftIndex += 1;
    } else if (nextRight !== undefined) {
      merged.push(nextRight);
      rightIndex += 1;
    }
    if (merged.length % LIMITS.sliceSize === 0) {
      await othersTurn();
    }
  }
  return merged;
}

/** The index of the first entry that comes after `place`, which need not be there any more. */
function placeAfter(listing: readonly Found[], place: Placed): number {
  let low = 0;
  let high = listing.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const entry = listing[middle];
    assert(entry !== undefined, 'nativeDialogs: the middle of a range is in it');
    if (compare(entry, place) <= 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function cursorAt(place: Placed): string {
  return Buffer.from(JSON.stringify({ folder: place.kind === 'folder', name: place.name })).toString('base64url');
}

function parseCursor(cursor: string): Placed | undefined {
  try {
    const source = record(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return { kind: source['folder'] === true ? 'folder' : 'file', name: text(source['name']) };
  } catch {
    return undefined;
  }
}

// ───────────────────────────── Places to start from ─────────────────────────────

/** The home folder, the top of the file system or each Windows drive, and the volumes mounted now. */
export async function pickerPlaces(host: PickerHost = thisComputer()): Promise<readonly PickerPlace[]> {
  const home: PickerPlace = { kind: 'home', path: host.homeDirectory, label: undefined };
  if (host.platform === 'win32') {
    return [home, ...(await windowsDrives(host))];
  }
  return [home, { kind: 'root', path: '/', label: undefined }, ...(await mountedVolumes(host.platform))];
}

async function windowsDrives(host: PickerHost): Promise<readonly PickerPlace[]> {
  // `IsReady` is asked first: a label read from an empty card reader or a lost network drive throws.
  const program = powerShellCommand([
    "[IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name + '|' + $(if ($_.DriveType -ne 'Network' -and $_.IsReady) { $_.VolumeLabel }) }",
  ]);
  const listed = await host.run({ ...program, timeoutMs: LIMITS.commandMs });
  const drives = (listed.ok ? listed.value.stdout : '').split(/\r?\n/).flatMap((line): readonly PickerPlace[] => {
    const [, drive, label] = /^([A-Z]:\\)\|(.*)$/.exec(line) ?? [];
    return drive === undefined ? [] : [{ kind: 'drive', path: drive, label: label === '' ? undefined : label }];
  });
  // The drive Windows itself is on is there whatever PowerShell said.
  return drives.length > 0 ? drives : [{ kind: 'drive', path: `${host.environment['SystemDrive'] ?? 'C:'}\\`, label: undefined }];
}
