// Where the services can read a file or folder the person dropped on the page.
//
// Electron's window knows the file's own path (`window.avb.getFilePath`), and the services read it where it lies. A
// browser tells a page nothing about where a file came from, so the tab's transport (./transport/uploads.ts)
// sends the file's bytes to the server, which keeps a copy and answers the copy's path. The callers below hand either
// path to the same channels (`assets:upload`, `files:import`, …), which copy from it.
//
// A dropped folder is a `File` with no bytes; what is in it is reached through its directory entry, which a browser
// gives only while the drop is being handled. `filesOfDrop` reads the files off the drop and remembers each folder's
// entry with it, so the rest of the way a dropped folder is passed along like a file.
import { parsedPayload } from './payloads';

/** How the page sends what it was given to the server (./transport/uploads.ts). Each answers the path of the copy. */
export interface FileSender {
  readonly file: (file: File) => Promise<string>;
  readonly folder: (folder: FileSystemDirectoryEntry, options?: FolderSendOptions) => Promise<string>;
}

export interface FolderSendOptions {
  /** Folders of this name are left out, wherever they are in the folder. */
  readonly leaveOut?: readonly string[];
  /** Called after each file, with how many have gone. */
  readonly onProgress?: (fileCount: number) => void;
}

let sender: FileSender | undefined;
const folders = new WeakMap<File, FileSystemDirectoryEntry>();
/** Paths of copies the server made for this page, so only those are ever asked to be let go. */
const copies = new Set<string>();

/** Says dropped files reach the services by `next`: called once, by a browser's transport. */
export function sendDroppedFilesWith(next: FileSender): void {
  sender = next;
}

/** How this page sends files to the server, or undefined where files have paths (Electron's window). */
export function fileSender(): FileSender | undefined {
  return sender;
}

/** The files of a drop, its folders included. Read while the drop is handled: the browser empties it afterwards. */
export function filesOfDrop(transfer: DataTransfer): readonly File[] {
  if (sender === undefined) {
    return [...transfer.files];
  }
  const files: File[] = [];
  for (const item of transfer.items) {
    const file = item.kind === 'file' ? (item.getAsFile() ?? undefined) : undefined;
    if (file !== undefined) {
      const entry = item.webkitGetAsEntry();
      if (entry !== null && isFolderEntry(entry)) {
        folders.set(file, entry);
      }
      files.push(file);
    }
  }
  return files;
}

/** The directory entry of a dropped folder, or undefined for a file. */
export function folderEntryOf(file: File): FileSystemDirectoryEntry | undefined {
  return folders.get(file);
}

function isFolderEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

/**
 * The path of each of `files` the services can read, in order; a file with neither a path nor a way to be sent is
 * left out, as a file without a path always was. Rejects when sending one fails: nothing was copied anywhere yet,
 * and the caller says so with its other failures.
 */
export async function droppedFilePaths(files: readonly File[]): Promise<readonly string[]> {
  const paths: string[] = [];
  // One at a time: a drop of many large files would otherwise all be in flight at once.
  for (const file of files) {
    const own = window.avb.getFilePath(file);
    if (own !== undefined && own !== '') {
      paths.push(own);
    } else if (sender !== undefined) {
      const folder = folders.get(file);
      const copy = await (folder === undefined ? sender.file(file) : sender.folder(folder));
      copies.add(copy);
      paths.push(copy);
    }
  }
  return paths;
}

/**
 * Tells the server the copies among `paths` have been read and may go. A path that is no copy of this page's (the
 * person's own file) is left alone. Nothing waits for it: a copy that stays goes when the server stops.
 */
export function releaseCopies(paths: readonly string[]): void {
  const uploaded = paths.filter((path) => copies.delete(path));
  if (uploaded.length > 0) {
    parsedPayload('folders:release', { uploaded })
      .then((payload) => window.avb.releaseUploads(payload))
      .catch((error: unknown) => {
        console.warn('[uploads] copies the server made were not removed; they go when it stops:', error);
      });
  }
}
