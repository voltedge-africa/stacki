// The freedesktop.org Trash specification 1.0 (https://specifications.freedesktop.org/trash-spec/): the bin that
// GNOME, KDE, Xfce and Cinnamon's file managers show and restore from.
//
// Which bin an item goes to:
//   1. the home trash, `$XDG_DATA_HOME/Trash`, when the item is on the same volume;
//   2. its own volume's: `$topdir/.Trash/$uid` where an administrator made a sticky `.Trash`, else `$topdir/.Trash-$uid`;
//   3. the home trash again, by copying, when the volume takes no bin (it is read by others too, or a rename across
//      two mounts of one volume is refused). The original goes only once the copy is complete.
//
// A bin holds `files/<name>` and `info/<name>.trashinfo`, which says where the item came from. The info file is made
// first and exclusively, so it is what reserves a name: two programs binning `a.txt` at once get two names.
//
// Not done: the optional `directorysizes` cache, which only saves a file manager from measuring a folder itself.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { assert } from '../../../shared/core/assert';
import { err, ok } from '../../../shared/core/result';
import type { TrashHost } from './trash';
import { systemFailure, type TrashFailure, type TrashResult } from './trashResult';
import { hostWords } from '../hostWords';

const LIMITS = {
  /** Linux's longest file name, in bytes. */
  nameBytesMax: 255,
  /** The shortest longest-name in use: eCryptfs, which encrypted home folders are kept in. */
  nameBytesSmall: 140,
  /** Names tried in order (`a.txt`, `a.2.txt`, …) before a random one, which is free however many are taken. */
  numberedNamesMax: 100,
  /** Random names tried; a second one is already unheard of. */
  randomNamesMax: 5,
} as const satisfies Record<string, number>;

const INFO_SUFFIX = '.trashinfo';
/** Only the person themself reads their bin (the specification asks for it on shared volumes). */
const PRIVATE_FOLDER = 0o700;
/** The bit on `/tmp`-like folders: everyone may add, only the owner may remove. */
const STICKY_BIT = 0o1000;

interface Bin {
  readonly folder: string;
  /** What `Path=` is relative to: a volume's bin travels with the volume, so its paths do too. Undefined for the home trash. */
  readonly topFolder: string | undefined;
}

/** A name held in a bin: its info file exists, its place in `files` is empty. */
interface Reservation {
  readonly place: string;
  readonly infoFile: string;
}

export async function moveToFreedesktopTrash(item: string, host: Pick<TrashHost, 'environment' | 'homeDirectory' | 'userId' | 'now'>): Promise<TrashResult> {
  try {
    // Named by its folder's real path, so the volume is the one the item is on and a restore needs no link to be there.
    const source = path.join(await fs.promises.realpath(path.dirname(item)), path.basename(item));
    const home = await homeBin(host);
    if (isInsideOrEqual(source, await fs.promises.realpath(home.folder))) {
      return err({ kind: 'refused', code: 'EINVAL', detail: 'The Trash cannot be put in itself.' });
    }
    // The volume that holds the item's entry, which is what a rename changes, not the one mounted on the item.
    const volume = (await fs.promises.stat(path.dirname(source))).dev;
    const sameVolume = (await fs.promises.stat(home.folder)).dev === volume;
    const bin = sameVolume ? home : ((await volumeBin(source, volume, host)) ?? home);
    const moved = await moveInto(bin, source, host.now());
    if (moved === 'moved') {
      return ok(undefined);
    }
    if ((await fs.promises.lstat(source)).dev !== volume) {
      // Copying would empty the volume mounted here and then fail to remove the place it is mounted on.
      return err({ kind: 'refused', code: 'EBUSY', detail: hostWords('error.server.trashOtherVolume') });
    }
    return await copyInto(home, source, host.now());
  } catch (error: unknown) {
    return err(systemFailure(error));
  }
}

function isInsideOrEqual(folder: string, candidate: string): boolean {
  return candidate === folder || candidate.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
}

async function homeBin(host: Pick<TrashHost, 'environment' | 'homeDirectory'>): Promise<Bin> {
  const data = host.environment['XDG_DATA_HOME'];
  const base = data !== undefined && path.isAbsolute(data) ? data : path.join(host.homeDirectory, '.local', 'share');
  const folder = path.join(base, 'Trash');
  await makeBinFolders(folder);
  return { folder, topFolder: undefined };
}

async function makeBinFolders(folder: string): Promise<void> {
  for (const part of [folder, path.join(folder, 'files'), path.join(folder, 'info')]) {
    await fs.promises.mkdir(part, { recursive: true, mode: PRIVATE_FOLDER });
  }
}

// ───────────────────────────── The bin on another volume ─────────────────────────────

/** The person's bin at the top of the item's volume, or undefined when it cannot have one. */
async function volumeBin(source: string, volume: number, host: Pick<TrashHost, 'userId'>): Promise<Bin | undefined> {
  if (host.userId === undefined) {
    return undefined;
  }
  const topFolder = await volumeTop(source, volume);
  const shared = path.join(topFolder, '.Trash');
  const folders = (await isStickyFolder(shared)) ? [path.join(shared, String(host.userId))] : [];
  folders.push(path.join(topFolder, `.Trash-${host.userId}`));
  for (const folder of folders) {
    if (await isUsableBin(folder, host.userId)) {
      return { folder, topFolder };
    }
  }
  return undefined;
}

/** The highest folder above the item that is still on its volume. */
async function volumeTop(source: string, volume: number): Promise<string> {
  let top = path.dirname(source);
  let above = path.dirname(top);
  while (above !== top && (await fs.promises.stat(above)).dev === volume) {
    top = above;
    above = path.dirname(top);
  }
  return top;
}

// The specification: a `.Trash` that is a link, or that lacks the sticky bit, must not be used, since anyone could
// have put it there to collect what others throw away.
async function isStickyFolder(folder: string): Promise<boolean> {
  try {
    const found = await fs.promises.lstat(folder);
    return found.isDirectory() && (found.mode & STICKY_BIT) !== 0;
  } catch {
    return false;
  }
}

async function isUsableBin(folder: string, userId: number): Promise<boolean> {
  try {
    await fs.promises.mkdir(folder, { mode: PRIVATE_FOLDER }).catch((error: unknown) => {
      if (systemFailure(error).code !== 'EEXIST') {
        throw error;
      }
    });
    // Made by someone else, or a link to elsewhere: not this person's bin.
    const found = await fs.promises.lstat(folder);
    if (!found.isDirectory() || found.uid !== userId) {
      return false;
    }
    await makeBinFolders(folder);
    return true;
  } catch {
    // A volume the person may read but not write at its top, or one mounted read-only.
    return false;
  }
}

// ───────────────────────────── Putting an item in a bin ─────────────────────────────

async function moveInto(bin: Bin, source: string, now: Date): Promise<'moved' | 'other-volume'> {
  const reserved = await reserve(bin, source, now);
  try {
    await fs.promises.rename(source, reserved.place);
    return 'moved';
  } catch (error: unknown) {
    await fs.promises.rm(reserved.infoFile, { force: true });
    // Two mounts of one volume, or a btrfs subvolume, look alike to `stat` and still refuse a rename.
    if (systemFailure(error).code === 'EXDEV') {
      return 'other-volume';
    }
    throw error;
  }
}

async function copyInto(home: Bin, source: string, now: Date): Promise<TrashResult> {
  const reserved = await reserve(home, source, now);
  try {
    await fs.promises.cp(source, reserved.place, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  } catch (error: unknown) {
    // An unfinished copy is not something to restore from. The original has not been touched.
    await removeTree(reserved.place).catch(() => undefined);
    await fs.promises.rm(reserved.infoFile, { force: true });
    return err(systemFailure(error));
  }
  try {
    await fs.promises.rm(source, { recursive: true });
    return ok(undefined);
  } catch (error: unknown) {
    // Part of the original may be gone, so the complete copy stays in the bin.
    const failure: TrashFailure = { ...systemFailure(error), kind: 'original-remains' };
    return err(failure);
  }
}

// A copied folder keeps its mode, and what is in a read-only one cannot be removed.
async function removeTree(folder: string): Promise<void> {
  const pending = [folder];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    const entries = await fs.promises.readdir(current, { withFileTypes: true }).catch(() => []);
    if (entries.length > 0) {
      await fs.promises.chmod(current, PRIVATE_FOLDER);
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        pending.push(path.join(current, entry.name));
      }
    }
  }
  await fs.promises.rm(folder, { recursive: true, force: true });
}

async function reserve(bin: Bin, source: string, now: Date): Promise<Reservation> {
  const from = bin.topFolder === undefined ? source : path.relative(bin.topFolder, source);
  assert(!from.startsWith('..'), 'Trash: an item is under the top of its own volume');
  const contents = trashInfo(from, now);
  for (const name of candidateNames(path.basename(source))) {
    const infoFile = path.join(bin.folder, 'info', name + INFO_SUFFIX);
    try {
      await fs.promises.writeFile(infoFile, contents, { flag: 'wx', mode: 0o600 });
    } catch (error: unknown) {
      const { code } = systemFailure(error);
      if (code === 'EEXIST' || code === 'ENAMETOOLONG') {
        continue;
      }
      throw error;
    }
    // A file left in the bin without its info would be replaced by the rename, so its name counts as taken.
    const place = path.join(bin.folder, 'files', name);
    if (await isFree(place)) {
      return { place, infoFile };
    }
    await fs.promises.rm(infoFile, { force: true });
  }
  throw new Error('Trash: no free name was found in the bin.');
}

async function isFree(place: string): Promise<boolean> {
  try {
    await fs.promises.lstat(place);
    return false;
  } catch (error: unknown) {
    if (systemFailure(error).kind === 'missing') {
      return true;
    }
    throw error;
  }
}

/** The names to try, as GNOME numbers them: `a.txt`, `a.2.txt`, `a.3.txt`, then random ones. */
function* candidateNames(name: string): Generator<string> {
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  const numbered = (label: string, bytesMax: number): string => {
    const tail = `${label}${extension}`;
    // An extension long enough to fill the name on its own is not one; the whole name is cut then.
    const room = bytesMax - Buffer.byteLength(INFO_SUFFIX) - Buffer.byteLength(tail);
    return room > 0 ? cutToBytes(stem, room) + tail : cutToBytes(name, bytesMax - Buffer.byteLength(INFO_SUFFIX) - label.length) + label;
  };
  yield numbered('', LIMITS.nameBytesMax);
  for (let count = 2; count <= LIMITS.numberedNamesMax; count += 1) {
    yield numbered(`.${count}`, LIMITS.nameBytesMax);
  }
  for (let tries = 0; tries < LIMITS.randomNamesMax; tries += 1) {
    yield numbered(`.${randomBytes(8).toString('hex')}`, LIMITS.nameBytesSmall);
  }
}

// The name inside the bin only; `Path=` keeps the item's own name whole.
function cutToBytes(text: string, bytesMax: number): string {
  let bytes = 0;
  let kept = '';
  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > bytesMax) {
      return kept;
    }
    kept += character;
  }
  return kept;
}

/** The info file: the path percent-encoded as in a URL with its slashes kept, and the local time without a zone. */
function trashInfo(from: string, now: Date): string {
  const encoded = from.split(path.sep).map(encodeURIComponent).join('/');
  const two = (value: number): string => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const time = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
  return `[Trash Info]\nPath=${encoded}\nDeletionDate=${date}T${time}\n`;
}
