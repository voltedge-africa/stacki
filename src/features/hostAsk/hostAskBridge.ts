// The renderer's side of the server's questions and the folder browser's calls (shared/ipc/hostAsks.ts).
import {
  parseFolderFoundReply,
  parseFolderPageReply,
  parseFolderPathReply,
  parseFolderPlacesReply,
  parseHostAsk,
  type FolderPage,
  type FolderPlace,
  type FolderResult,
  type HostAnswer,
  type HostAsk,
} from '../../../shared/ipc/hostAsks';
import { parseIpcPayload, type IpcPayloads } from '../../../shared/ipc/ipcPayloads';

export function subscribeHostAsks(listener: (ask: HostAsk) => void): () => void {
  return window.avb.onHostAsk((input) => listener(parseHostAsk(input)));
}

/** Answers a question of the server's. A question another page answered first is simply over. */
export function answerHostAsk(id: string, answer: HostAnswer): void {
  window.avb.answerHostAsk(parseIpcPayload('host:answer', { id, answer })).catch((error: unknown) => {
    // The server has gone, and its question with it.
    console.warn('[host] an answer did not reach the server:', error);
  });
}

export async function listFolder(request: IpcPayloads['folders:list']): Promise<FolderResult<FolderPage>> {
  return parseFolderPageReply(await window.avb.listFolder(parseIpcPayload('folders:list', request)));
}

export async function folderPlaces(): Promise<FolderResult<readonly FolderPlace[]>> {
  return parseFolderPlacesReply(await window.avb.folderPlaces(parseIpcPayload('folders:places', undefined)));
}

export async function createFolder(parent: string, name: string): Promise<FolderResult<string>> {
  return parseFolderPathReply(await window.avb.createFolder(parseIpcPayload('folders:create', { parent, name })));
}

export async function findDroppedFolder(dropped: IpcPayloads['folders:find']): Promise<string | undefined> {
  const found = parseFolderFoundReply(await window.avb.findDroppedFolder(parseIpcPayload('folders:find', dropped)));
  return found.ok ? found.value : undefined;
}

export async function keepUploadedFolder(uploaded: string, parent: string): Promise<FolderResult<string>> {
  return parseFolderPathReply(await window.avb.keepUploadedFolder(parseIpcPayload('folders:keep', { uploaded, parent })));
}
