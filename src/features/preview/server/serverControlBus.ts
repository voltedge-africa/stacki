// The preview server's state for the part that draws it (the status dot), and the actions it asks for. The app's
// lifecycle owns the server and fills this in (src/app/state/appPreviewServer.ts); the dot lives in the address bar, so
// it passes through here. Nothing covers the canvas during a restart: the page last drawn stays until the new one has
// painted (PreviewFrame.tsx). Module state, because there is one preview per window.
import { SERVER_STATUS_INITIAL, type ServerStatus } from './serverStatus';
import { createStore, useStoreValue } from '../../../ui/createStore';

export interface ServerControlActions {
  readonly start: () => void;
  readonly stop: () => void;
  readonly restart: () => void;
  readonly showOutput: () => void;
}

export interface ServerControlView {
  readonly status: ServerStatus;
  /** Undefined while no project owns the server (no dot is drawn then). */
  readonly actions: ServerControlActions | undefined;
  /** Whether there is any server output to show. */
  readonly hasOutput: boolean;
}

const view = createStore<ServerControlView>({ status: SERVER_STATUS_INITIAL, actions: undefined, hasOutput: false });

export function publishServerStatus(status: ServerStatus): void {
  if (status !== view.get().status) {
    view.set({ ...view.get(), status });
  }
}

export function publishServerOutput({ hasOutput }: { readonly hasOutput: boolean }): void {
  if (hasOutput !== view.get().hasOutput) {
    view.set({ ...view.get(), hasOutput });
  }
}

/** The project's actions; the returned release takes them away again when the project closes. */
export function adoptServerActions(actions: ServerControlActions): () => void {
  view.set({ ...view.get(), actions });
  return () => {
    if (view.get().actions === actions) {
      view.set({ ...view.get(), actions: undefined });
    }
  };
}

export function serverControlView(): ServerControlView {
  return view.get();
}

export function useServerControl(): ServerControlView {
  return useStoreValue(view);
}
