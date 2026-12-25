// The renderer's side of the server's questions and the folder browser's calls (shared/ipc/hostAsks.ts).
import {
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
import type { IpcPayloads } from '../../../shared/ipc/ipcPayloads';
import { parsedPayload } from '../../ipc/payloads';

export function subscribeHostAsks(listener: (ask: HostAsk) => void): () => void {
  return window.avb.onHostAsk((input) => listener(parseHostAsk(input)));
}

/** Answers a question of the server's. A question another page answered first is simply over. */
export function answerHostAsk(id: string, answer: HostAnswer): void {
  parsedPayload('host:answer', { id, answer })
    .then((payload) => window.avb.answerHostAsk(payload))
    .catch((error: unknown) => {
      // The server has gone, and its question with it.
      console.warn('[host] an answer did not reach the server:', error);
    });
}

export async function listFolder(request: IpcPayloads['folders:list']): Promise<FolderResult<FolderPage>> {
  return parseFolderPageReply(await window.avb.listFolder(await parsedPayload('folders:list', request)));
}

export async function folderPlaces(): Promise<FolderResult<readonly FolderPlace[]>> {
  return parseFolderPlacesReply(await window.avb.folderPlaces(await parsedPayload('folders:places', undefined)));
}

export async function createFolder(parent: string, name: string): Promise<FolderResult<string>> {
  return parseFolderPathReply(await window.avb.createFolder(await parsedPayload('folders:create', { parent, name })));
}
