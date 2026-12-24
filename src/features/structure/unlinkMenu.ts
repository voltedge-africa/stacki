// Whether the element menu offers "Unlink component", and what it does. Only a mode that can turn an instance into
// plain elements offers it (src/app/designMode, an experimental and removable feature); everywhere else the row is
// not there at all.

import { createStore, useStoreValue } from '../../ui/createStore';
export interface UnlinkOffer {
  /** The row's words, in the interface language. */
  readonly label: string;
  readonly unlink: (nodeId: string) => void;
}

const offer = createStore<UnlinkOffer | undefined>(undefined);

export function setUnlinkMenu(next: UnlinkOffer | undefined): void {
  offer.set(next);
}

/** The offer now, for an action taken outside React's render. */
export const currentUnlinkMenu = (): UnlinkOffer | undefined => offer.get();

export function useUnlinkMenu(): UnlinkOffer | undefined {
  return useStoreValue(offer);
}
