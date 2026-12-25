// What a page in a browser asks of the server in place of a native window (shared/ipc/hostAsks.ts): the answers to
// the server's questions, the folder browser's listings, what becomes of the files the page sent, the in-app menu's
// window commands, and the person's preferences.
//
// Under Electron the window does all of it itself: the platform leaves `remote` out, the page never asks, and a call
// that came anyway is told that the folder browser is not there. Preferences are kept under both, so what a person
// arranged in Electron's window is there when a browser opens the same data folder.
//
// Reach. The folder browser lists any folder the person's account can read, as the system's own picker does. It is
// behind the session like every other call (electron/http/localAccess.ts). It never writes but to make one folder the
// person named, and to put a folder they dropped where they chose.
import fs from 'node:fs';
import path from 'node:path';
import { definedFields } from '../../shared/core/boundary';
import type { FolderFailure, FolderPlace } from '../../shared/ipc/hostAsks';
import type { PreferenceStore } from '../app/preferenceStore';
import { listFolderPage, pickerPlaces } from '../host/node/nativeDialogs';
import type { PlatformHost } from '../host/platformHost';
import { fileCopiedFrom } from '../project/uploadedCopies';
import type { MainHost } from './mainHost';

export interface PageHostOptions {
  readonly remote: PlatformHost['remote'];
  readonly paths: PlatformHost['paths'];
  /** Folders the person had projects in: where a dropped folder most likely is. */
  readonly recentProjects: () => readonly string[];
  readonly preferences: PreferenceStore;
}

type Refused = { readonly ok: false; readonly reason: FolderFailure };
const UNAVAILABLE: Refused = { ok: false, reason: 'unavailable' };

export function registerPageHostHandlers(host: Pick<MainHost, 'ipcMain' | 'assertInProject' | 'sendToOthers'>, options: PageHostOptions): void {
  const { ipcMain } = host;
  const { remote } = options;
  ipcMain.handle('host:answer', (_event, { id, answer }) => ({ taken: remote?.asks.answer(id, answer) ?? false }));
  ipcMain.handle('host:command', async (_event, { command }) => ({ done: (await remote?.run(command)) ?? false }));
  ipcMain.handle('host:copy', async (_event, { text }) => ({ done: (await remote?.copy(text)) ?? false }));
  ipcMain.handle('preferences:keep', (_event, { changes }) => {
    options.preferences.keep(changes);
    host.sendToOthers('preferences:changed', { changes });
    return { saved: true };
  });
  ipcMain.handle('folders:list', async (_event, request) => {
    if (remote === undefined) {
      return UNAVAILABLE;
    }
    const { cursor, ...where } = request;
    const page = await listFolderPage({ ...where, ...(cursor === undefined ? {} : { cursor }) });
    return page.ok
      ? { ok: true, value: definedFields({ ...page.value, entries: page.value.entries.map((entry) => definedFields({ ...entry })) }) }
      : { ok: false, reason: page.error };
  });
  ipcMain.handle('folders:places', async () => (remote === undefined ? UNAVAILABLE : { ok: true, value: await places(options.paths) }));
  ipcMain.handle('folders:create', async (_event, { parent, name }) => (remote === undefined ? UNAVAILABLE : createFolder(parent, name)));
  ipcMain.handle('folders:find', async (_event, dropped) => {
    if (remote === undefined) {
      return UNAVAILABLE;
    }
    const near = options.recentProjects().map((project) => path.dirname(project));
    const usual = (await places(options.paths)).filter((place) => place.kind !== 'root' && place.kind !== 'drive').map((place) => place.path);
    return { ok: true, value: await folderHolding([...new Set([...near, ...usual])], dropped) };
  });
  ipcMain.handle('folders:keep', async (_event, { uploaded, parent }) => {
    if (remote === undefined || !isUpload(remote.uploadsRoot, uploaded)) {
      return UNAVAILABLE;
    }
    return keepFolder(uploaded, parent);
  });
  ipcMain.handle('folders:projectFile', async (_event, { projectPath, uploaded }) => {
    if (remote === undefined || !isUpload(remote.uploadsRoot, uploaded)) {
      return UNAVAILABLE;
    }
    host.assertInProject(path.join(projectPath, 'package.json'));
    return { ok: true, value: await fileCopiedFrom(projectPath, uploaded) };
  });
  ipcMain.handle('folders:release', async (_event, { uploaded }) => {
    for (const copy of uploaded) {
      if (remote !== undefined && isUpload(remote.uploadsRoot, copy)) {
        await fs.promises.rm(uploadFolderOf(remote.uploadsRoot, copy), { recursive: true, force: true });
      }
    }
    return { ok: true };
  });
}

/** Where the folder browser starts from: the person's own folders that exist, then the disks. */
async function places(paths: PlatformHost['paths']): Promise<FolderPlace[]> {
  const home = paths.home();
  const own: readonly FolderPlace[] = [
    { kind: 'documents', path: paths.documents() },
    { kind: 'desktop', path: path.join(home, 'Desktop') },
    { kind: 'downloads', path: path.join(home, 'Downloads') },
  ];
  const [first, ...disks] = await pickerPlaces();
  const listed = [...(first === undefined ? [] : [first]), ...own.filter((place) => place.path !== home && isFolder(place.path)), ...disks];
  return listed.map(({ kind, path: at, label }) => definedFields({ kind, path: at, label }));
}

function isFolder(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

async function createFolder(parent: string, name: string): Promise<{ readonly ok: true; readonly value: string } | Refused> {
  // One name directly in `parent`: a separator would make a folder somewhere the person is not looking.
  if (name.trim() === '' || name === '.' || name === '..' || /[\\/\0]/.test(name) || !path.isAbsolute(parent)) {
    return { ok: false, reason: 'bad-name' };
  }
  const folder = path.join(parent, name);
  try {
    await fs.promises.mkdir(folder);
    return { ok: true, value: folder };
  } catch (error: unknown) {
    return { ok: false, reason: failureOf(error) };
  }
}

function failureOf(error: unknown): FolderFailure {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'EEXIST':
    case 'ENOTEMPTY':
      return 'exists';
    case 'ENOENT':
      return 'missing';
    case 'ENOTDIR':
      return 'not-a-folder';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'not-allowed';
    case 'EINVAL':
    case 'ENAMETOOLONG':
      return 'bad-name';
    default:
      return 'unreadable';
  }
}

/**
 * The folder called `name` in one of `parents` that holds exactly what was seen in the dropped one. A browser tells a
 * page what is in a dropped folder and never where it is; a folder of that name with every one of those names in it,
 * and no other, is the one the person dragged.
 */
async function folderHolding(
  parents: readonly string[],
  dropped: { readonly name: string; readonly entries: readonly { readonly name: string; readonly kind: 'folder' | 'file' }[] },
): Promise<string | undefined> {
  if (dropped.entries.length === 0 || path.basename(dropped.name) !== dropped.name) {
    return undefined;
  }
  const wanted = new Map(dropped.entries.map((entry) => [entry.name, entry.kind]));
  for (const parent of parents) {
    const folder = path.join(parent, dropped.name);
    const held = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => undefined);
    // A link is told by what it leads to in a browser and as a link here, so only its name is compared.
    const same = held?.every((entry) => entry.isSymbolicLink() || wanted.get(entry.name) === (entry.isDirectory() ? 'folder' : 'file')) ?? false;
    if (same && held?.length === wanted.size && held.every((entry) => wanted.has(entry.name))) {
      return folder;
    }
  }
  return undefined;
}

/** Whether `target` is a file or folder a page sent: inside a folder of its own under the uploads. */
function isUpload(uploadsRoot: string, target: string): boolean {
  const inside = path.relative(uploadsRoot, path.resolve(target));
  return inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside) && inside.includes(path.sep);
}

/** The folder one upload has to itself. */
function uploadFolderOf(uploadsRoot: string, target: string): string {
  const [own = ''] = path.relative(uploadsRoot, path.resolve(target)).split(path.sep);
  return path.join(uploadsRoot, own);
}

async function keepFolder(uploaded: string, parent: string): Promise<{ readonly ok: true; readonly value: string } | Refused> {
  if (!path.isAbsolute(parent)) {
    return { ok: false, reason: 'not-absolute' };
  }
  const target = path.join(parent, path.basename(uploaded));
  if (fs.existsSync(target)) {
    return { ok: false, reason: 'exists' };
  }
  try {
    await fs.promises.rename(uploaded, target);
    return { ok: true, value: target };
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) {
      return { ok: false, reason: failureOf(error) };
    }
  }
  // Another disk: copied whole, and only then is the upload let go.
  try {
    await fs.promises.cp(uploaded, target, { recursive: true, errorOnExist: true, force: false });
    await fs.promises.rm(uploaded, { recursive: true, force: true });
    return { ok: true, value: target };
  } catch (error: unknown) {
    return { ok: false, reason: failureOf(error) };
  }
}
