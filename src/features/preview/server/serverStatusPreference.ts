// Whether the server status dot is always shown ("Show server status" in Settings, off by default). The preference
// lives in the app's own settings file (main process, `showServerStatus`), once per person and never in a project.
//
// The renderer keeps one copy, read the first time the dot asks and replaced when the person flips the switch, so
// the dot follows the switch at once. Off until read: the dot is quiet by default, and a hidden dot that appears a
// moment later is better than a shown one that vanishes. Studio and the demo have no settings file and keep it off.
import { parseIpcPayload } from '../../../../shared/ipc/ipcPayloads';
import { parsePreferences } from '../../../../shared/ipc/preferences';
import { createStore, sourceOf, useStoreValue, type ReadonlyStore } from '../../../ui/createStore';

const alwaysShown = createStore(false);
let loadStarted = false;

/** Used by the loader and by Settings when the switch flips. */
export function publishServerStatusShown({ shown }: { readonly shown: boolean }): void {
  alwaysShown.set(shown);
}

function subscribe(listener: () => void): () => void {
  const unsubscribe = alwaysShown.subscribe(listener);
  loadOnce();
  return unsubscribe;
}

// The store as the hook reads it: the first reader has the saved choice read.
const subscribed: ReadonlyStore<boolean> = { get: alwaysShown.get, subscribe, source: sourceOf({ get: alwaysShown.get, subscribe }) };

export function useServerStatusAlwaysShown(): boolean {
  return useStoreValue(subscribed);
}

function loadOnce(): void {
  if (loadStarted) {
    return;
  }
  loadStarted = true;
  if (typeof window === 'undefined' || typeof window.avb?.settings !== 'function') {
    return;
  }
  // A reply that does not parse is reported like a failed read: the dot keeps its quiet default either way.
  void window.avb
    .settings(parseIpcPayload('settings:get', undefined))
    .then((reply: unknown) => publishServerStatusShown({ shown: parsePreferences(reply).showServerStatus }))
    .catch((error: unknown) => console.error('Reading the server status preference failed', error));
}
