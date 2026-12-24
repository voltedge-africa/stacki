import { useCallback, useSyncExternalStore } from 'react';
import type { ScanComponent } from '../../../shared/properties/projectScan';
import type { PreviewPriority } from '../../../shared/properties/previewQueue';
import type { TileState } from '../../../shared/properties/previewTile';
import { TILE_IDLE } from '../../../shared/properties/previewTile';
import type { TrailingSlash } from '../../editor/pageState';
import { componentPreviewURL } from './paletteModel';
import { PreviewSnapshotStore, storeFor, type TileRequest, type TileSource } from './previewSnapshotStore';
import { indexedDBPersistence } from './snapshotPersistence';
import { createFrameProducer } from './snapshotProducer';

// How the palette finds its tiles' store: one per project, made on first use with the browser's own
// IndexedDB behind it, kept across the palette closing and opening, and told when the dev server moves.

interface HostLinks {
  resolvePreviewURL: ((url: string) => Promise<string>) | undefined;
  devURL: string | undefined;
}

const links = new Map<string, HostLinks>();

/** Each project's cards on screen: the element their live frame goes in, by tile. Bounded by the cards mounted. */
const slots = new Map<string, Map<string, HTMLElement>>();

function slotsOf(projectKey: string): Map<string, HTMLElement> {
  const found = slots.get(projectKey);
  if (found !== undefined) {
    return found;
  }
  const made = new Map<string, HTMLElement>();
  slots.set(projectKey, made);
  return made;
}

/**
 * Live frames whose card went (a search hid it, the palette closed), kept loaded so the card shows them again without
 * loading: moved, not removed, into a parking place no one sees, where the browser paints and runs nothing for them.
 *
 * Only a few, and only where a frame can be moved without loading again (`moveBefore`, Chromium 133). A parked frame is a
 * whole page of the site, with the dev server's client and its open socket: 64 of them, the bound this had, held 128 MB
 * for a small site, and 8 hold 37 MB, most of it the first one's (measured in Chromium, 2026-12-24). Eight is about a
 * row's worth of cards leaving and coming back as a search is typed. Past them, and in every browser without
 * `moveBefore`, where a kept frame reloaded anyway, a card comes back on its picture (previewSnapshotStore.ts) while its
 * frame loads. A cache of drawings, not of anything the person made: every component still has its card.
 */
const PARKED_FRAMES_MAX = 8;
const parked = new Map<string, Map<string, HTMLIFrameElement>>();
let parkingPlace: HTMLElement | undefined;

function parkedOf(projectKey: string): Map<string, HTMLIFrameElement> {
  const found = parked.get(projectKey);
  if (found !== undefined) {
    return found;
  }
  const made = new Map<string, HTMLIFrameElement>();
  parked.set(projectKey, made);
  return made;
}

function parkingLot(): HTMLElement {
  if (parkingPlace === undefined || !parkingPlace.isConnected) {
    parkingPlace = document.createElement('div');
    parkingPlace.setAttribute('aria-hidden', 'true');
    // No size: a frame here is outside every viewport, so the browser throttles it (no painting, no animation frames).
    parkingPlace.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none';
    document.body.appendChild(parkingPlace);
  }
  return parkingPlace;
}

/**
 * Moves an element without unloading what is in it (`Element.moveBefore`), or undefined where the browser cannot: any
 * other move makes a frame load its page again.
 */
function frameMover(target: HTMLElement): ((frame: HTMLIFrameElement) => void) | undefined {
  const move: unknown = Reflect.get(target, 'moveBefore');
  if (typeof move !== 'function') {
    return undefined;
  }
  // Before the first child: a slot holds one frame, and the parking place keeps no order.
  return (frame) => void Reflect.apply(move, target, [frame, target.firstChild]);
}

/** A card's live slot appeared (`element`): it takes back its parked frame. Or it went (undefined): its frame is parked. */
export function setLiveSlot(projectKey: string, id: string, element: HTMLElement | undefined): void {
  const held = slotsOf(projectKey);
  const waiting = parkedOf(projectKey);
  if (element !== undefined) {
    held.set(id, element);
    const frame = waiting.get(id);
    if (frame !== undefined) {
      waiting.delete(id);
      frameMover(element)?.(frame);
    }
    return;
  }
  const frame = held.get(id)?.querySelector('iframe') ?? undefined;
  held.delete(id);
  const park = frame === undefined ? undefined : frameMover(parkingLot());
  if (frame === undefined || park === undefined) {
    return; // Nothing to keep, or no way to: the frame goes with its card.
  }
  waiting.delete(id);
  waiting.set(id, frame);
  park(frame);
  // Oldest first: a Map keeps insertion order, and a frame taken back and parked again goes to the end.
  for (const [oldest, old] of waiting) {
    if (waiting.size <= PARKED_FRAMES_MAX) {
      break;
    }
    waiting.delete(oldest);
    old.remove();
  }
}

/** Drops a project's parked frames: the dev server moved, so their pages are of a server that is gone. */
function dropParked(projectKey: string): void {
  const waiting = parkedOf(projectKey);
  for (const frame of waiting.values()) {
    frame.remove();
  }
  waiting.clear();
}

/** Whether a card's slot holds a live frame that has answered: the component is drawn in it and may be shown. */
export function hasAnsweredFrame(projectKey: string, id: string): boolean {
  return (slotsOf(projectKey).get(id)?.querySelector('iframe[data-answered="true"]') ?? undefined) !== undefined;
}

/** Whether a card's slot holds its live frame now, answered or still loading. */
export function hasLiveFrame(projectKey: string, id: string): boolean {
  return (slotsOf(projectKey).get(id)?.querySelector('iframe') ?? undefined) !== undefined;
}

/** The store of a project's pictures; the same one every time for the same project. */
export function previewStoreFor(
  projectKey: string,
  host: { readonly devURL: string | undefined; readonly resolvePreviewURL?: ((url: string) => Promise<string>) | undefined },
): PreviewSnapshotStore {
  const held: HostLinks = links.get(projectKey) ?? { resolvePreviewURL: undefined, devURL: undefined };
  links.set(projectKey, held);
  held.resolvePreviewURL = host.resolvePreviewURL;
  const store = storeFor(projectKey, () => {
    const produce = createFrameProducer({
      document: () => document,
      resolve: (url) => (held.resolvePreviewURL === undefined ? Promise.resolve(url) : held.resolvePreviewURL(url)),
      slot: (id) => slotsOf(projectKey).get(id),
      later: (id, message) => made.accept(id, message),
    });
    const made: PreviewSnapshotStore = new PreviewSnapshotStore(projectKey, produce, {
      persistence: indexedDBPersistence(typeof indexedDB === 'undefined' ? undefined : indexedDB),
      live: (id) => hasLiveFrame(projectKey, id),
    });
    return made;
  });
  if (held.devURL !== host.devURL) {
    // The server's address changed (a restart picks a new port): what waited for the old one is dropped, pictures stay.
    if (held.devURL !== undefined) {
      dropParked(projectKey);
      store.cancelWaiting();
      store.invalidateChecks();
    }
    held.devURL = host.devURL;
  }
  return store;
}

/** The identity of a component's tile within its project. */
export function tileId(component: ScanComponent): string {
  return component.file ?? [component.folder, `${component.name}.astro`].filter((part) => part !== '').join('/');
}

/** The tile for a component, or undefined when there is no server to render it with. */
export function tileSource(component: ScanComponent, devURL: string | undefined, trailingSlash: TrailingSlash): TileSource | undefined {
  if (devURL === undefined) {
    return undefined;
  }
  return { id: tileId(component), name: component.name, url: componentPreviewURL(devURL, component, trailingSlash, { layout: 'snapshot' }) };
}

export function tileRequests(
  components: readonly ScanComponent[],
  devURL: string | undefined,
  trailingSlash: TrailingSlash,
  visible: ReadonlySet<string>,
): readonly TileRequest[] {
  const requests: TileRequest[] = [];
  components.forEach((component, order) => {
    const source = tileSource(component, devURL, trailingSlash);
    if (source !== undefined) {
      const priority: PreviewPriority = visible.has(source.id) ? 'visible' : 'background';
      requests.push({ source, priority, order });
    }
  });
  return requests;
}

/** The state of one tile, re-read whenever the store changes it. */
export function useTileState(store: PreviewSnapshotStore | undefined, id: string | undefined): TileState {
  // Stable for a store: a new function each render would unsubscribe and subscribe again on every render.
  const subscribe = useCallback((listener: () => void): (() => void) => (store === undefined ? () => undefined : store.subscribe(listener)), [store]);
  return useSyncExternalStore(subscribe, () => (store === undefined || id === undefined ? TILE_IDLE : store.tile(id)));
}
