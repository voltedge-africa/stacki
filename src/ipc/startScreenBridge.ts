// What the start screen asks of the server about projects. Apart from appBridge.ts, which names most of a project's
// contracts: a screen with no project evaluates none of them.
import { optional, pathText, record, text } from '../../shared/core/boundary';
import { parsedPayload } from './payloads';

/** The project the server says this window owes. */
export function pendingProject(): Promise<string | undefined> {
  return window.avb.pendingProject().then((input) => optional(pathText)(input));
}

export function onAppProgress(callback: (message: string | undefined) => void): () => void {
  return window.avb.onProgress((input) => callback(optional(text)(record(input)['message'])));
}

/** Leaves the open project: for the recovery screen, which any page can be, and for leaving one. */
export function closeProject(nextProjectPath: string | undefined): Promise<void> {
  return parsedPayload('project:close', nextProjectPath)
    .then((payload) => window.avb.closeProject(payload))
    .then((input) => {
      // Checked here: the contract's `parseOkResult` is in a module that brings every channel's parser with it.
      if (record(input)['ok'] !== true) {
        throw new Error('OkResult.ok: expected true');
      }
    });
}
