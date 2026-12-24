// The file states undo steps hold, told once. An app that edits one file again and again leaves a history in which each
// step's "before" is the step before's "after", character for character; they arrive over IPC as separate strings, so a
// history of a large file held every version twice. Here a state that says what the last one of its path said is that
// one, so the history holds each version once. Nothing is dropped and no step is refused for it.
import type { AppFileState } from '../../../shared/properties/appFiles';

export type FileStateSharing = (states: readonly AppFileState[]) => readonly AppFileState[];

/** One per project window. Remembers the last state of each path only for as long as a step holds it. */
export function createFileStateSharing(): FileStateSharing {
  const latest = new Map<string, WeakRef<AppFileState>>();
  return (states) =>
    states.map((state) => {
      const last = latest.get(state.path)?.deref();
      // The comparison ends at the first different character, and costs a file's length only when they are the same.
      if (last?.kind === 'file' && state.kind === 'file' && last.base64 === state.base64) {
        return last;
      }
      latest.set(state.path, new WeakRef(state));
      return state;
    });
}
