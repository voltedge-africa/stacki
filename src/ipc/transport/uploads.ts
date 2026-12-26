// Sending the person's files to the server (POST /upload, electron/http/editorServer.ts): one file, or a dropped
// folder with everything in it. The body of each request is the file itself, which the browser streams from the disk,
// so a video is as large as it is and a folder holds as many files as it holds.
import { PAGE_ROUTES, parseUploadReply } from '../../../shared/ipc/wireProtocol';
import type { FileSender, FolderSendOptions } from '../droppedFiles';

/** Files on their way at once: enough that small ones do not wait for each other, few enough to leave the page its own requests. */
const TOGETHER = 4;

export function uploadsTo(origin: string, request: typeof fetch): FileSender {
  const send = async (fields: Readonly<Record<string, string>>, body: Blob | undefined): Promise<string> => {
    const answer = await request(`${origin}${PAGE_ROUTES.upload}?${new URLSearchParams(fields).toString()}`, {
      method: 'POST',
      ...(body === undefined ? {} : { body }),
    });
    if (!answer.ok) {
      throw new Error(`Webstudio could not take the file ${String(fields['name'])} (${String(answer.status)}).`); // i18n-ignore: an error's own text, shown as every channel failure's is.
    }
    const reply: unknown = await answer.json();
    return parseUploadReply(reply);
  };
  return {
    file: (file) => send({ name: file.name }, file),
    folder: async (folder, options = {}) => {
      const tree = newTree();
      // The folder itself first: an empty one has nothing else to say it by, and its path is the answer.
      const path = await send({ tree, name: folder.name, kind: 'folder' }, undefined);
      await sendInside(folder, folder.name, {
        ...options,
        send: (name, body) => send({ tree, name, ...(body === undefined ? { kind: 'folder' } : {}) }, body),
      });
      return path;
    },
  };
}

interface FolderWalk extends FolderSendOptions {
  readonly send: (name: string, body: Blob | undefined) => Promise<string>;
}

async function sendInside(folder: FileSystemDirectoryEntry, at: string, walk: FolderWalk): Promise<void> {
  let sent = 0;
  // Bounded by the folder: each folder in it is read once.
  for (let waiting = [{ folder, at }]; waiting.length > 0;) {
    const next: typeof waiting = [];
    for (const here of waiting) {
      const entries = await entriesOf(here.folder);
      const files: { readonly entry: FileSystemFileEntry; readonly name: string }[] = [];
      for (const entry of entries) {
        const name = `${here.at}/${entry.name}`;
        if (isFolder(entry)) {
          if (walk.leaveOut?.includes(entry.name) !== true) {
            next.push({ folder: entry, at: name });
          }
        } else if (isFile(entry)) {
          files.push({ entry, name });
        }
      }
      if (entries.length === 0) {
        await walk.send(here.at, undefined);
      }
      for (let index = 0; index < files.length; index += TOGETHER) {
        const together = files.slice(index, index + TOGETHER);
        await Promise.all(together.map(async ({ entry, name }) => walk.send(name, await fileOf(entry))));
        sent += together.length;
        walk.onProgress?.(sent);
      }
    }
    waiting = next;
  }
}

/** Everything directly in `folder`. The browser hands it out in batches and says it is done with an empty one. */
export async function entriesOf(folder: FileSystemDirectoryEntry): Promise<readonly FileSystemEntry[]> {
  const reader = folder.createReader();
  const entries: FileSystemEntry[] = [];
  for (let batch = await batchOf(reader); batch.length > 0; batch = await batchOf(reader)) {
    entries.push(...batch);
  }
  return entries;
}

function batchOf(reader: FileSystemDirectoryReader): Promise<readonly FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

function isFolder(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

/** The name the files of one folder share, so the server keeps them together. */
function newTree(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
