import { assert } from '../../shared/core/assert';
import { createStore, useStoreValue } from './createStore';

// Whether an editor side panel is being dragged to a new width. The canvas follows the
// panel live by CSS; it reads the phase to skip its width transition and to put off
// measures that render React (the fluid frame's size) until release, then run them once.
export type PanelDragPhase = 'idle' | 'dragging';

// One listener per mounted canvas; a handful at most. The cap catches a leaked subscription.
const store = createStore<PanelDragPhase>('idle');

export function panelDragPhase(): PanelDragPhase {
  return store.get();
}

export function setPanelDragPhase(next: PanelDragPhase): void {
  if (next === store.get()) {
    return;
  }
  store.set(next);
  assert(store.get() === next, 'A panel drag listener must not change the phase it is told about');
}

export function usePanelDragPhase(): PanelDragPhase {
  return useStoreValue(store);
}

export function subscribePanelDragPhase(listener: () => void): () => void {
  return store.subscribe(listener);
}
