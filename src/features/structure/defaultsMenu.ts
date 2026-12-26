// Whether the element menu offers "Set component defaults". It writes the project's insertion defaults
// (.webstudio/components.json), so a mode that must not change project settings takes the row away
// (src/app/designMode, an experimental and removable feature).

import { createStore, useStoreValue } from '../../ui/createStore';
const offered = createStore<'offered' | 'withheld'>('offered');

export function setDefaultsMenu(next: 'offered' | 'withheld'): void {
  offered.set(next);
}

export function useDefaultsMenu(): 'offered' | 'withheld' {
  return useStoreValue(offered);
}
