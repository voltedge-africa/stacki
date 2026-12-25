// The outgoing payload of one channel, checked by the contract's parser (shared/ipc/ipcPayloads.ts), which is read the
// first time a payload needs it. Why: that table holds every channel's parser and, through them, most of the contracts,
// which a start screen would otherwise evaluate before anybody has done anything. Calls answer in the order they were
// made, since each waits on the same one import.
import type { IpcChannel, IpcPayloads } from '../../shared/ipc/ipcPayloads';

let contract: Promise<typeof import('../../shared/ipc/ipcPayloads')> | undefined = undefined;

export async function parsedPayload<Channel extends IpcChannel>(channel: Channel, input: unknown): Promise<IpcPayloads[Channel]> {
  contract ??= import('../../shared/ipc/ipcPayloads');
  const { parseIpcPayload } = await contract;
  return parseIpcPayload(channel, input);
}
