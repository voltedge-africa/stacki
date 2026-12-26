import { useEffect, useRef, useState } from 'react';
import type { SharedDocument } from '../collaboration/useDocument';
import { flatten, type ParserNode } from '../source/source';
import type { usePreview } from '../preview/usePreview';
import { clearAssetRequest, getPendingAsset } from '../../../vendor/webstudio/src/ui/assetPick';
import { pathFor, previewSelection } from './previewSelection';
import { openingSelection } from './openingSelection';
import type { StudioLocation } from './studioRouter';
import type { ComponentFocus } from './editorNavigation';

export function useEditorSelection(
  file: string,
  page: string,
  nodes: readonly ParserNode[],
  document: SharedDocument | undefined,
  preview: ReturnType<typeof usePreview>,
  focus: ComponentFocus | undefined,
  place?: StudioLocation,
) {
  const selected = document?.selected ?? '';
  const occurrence = document?.selectedOccurrence ?? 0;
  const ready = document?.ready;
  const opened = useRef<SharedDocument>();
  const current = useRef({ preview, nodes });
  current.current = { preview, nodes };
  useEffect(() => {
    if (!document || !ready || opened.current === document) {
      return;
    }
    opened.current = document;
    // The element the location names (a reload, a link), when the file still has it.
    const named = namedElement(place, nodes);
    const id = named?.id ?? openingSelection(file, nodes)?.id ?? '';
    document.select(id, page, named?.occurrence ?? 0);
  }, [document, ready, file, page, nodes, place]);
  // Back and Forward within one file bring back the element that was selected there.
  const traversals = place?.traversals ?? 0;
  const latestPlace = useRef(place);
  latestPlace.current = place;
  const latestFile = useRef(file);
  latestFile.current = file;
  useEffect(() => {
    const named = namedElement(latestPlace.current, current.current.nodes);
    // Another file's element is selected when its document opens, above.
    const shown = opened.current;
    if (traversals > 0 && named !== undefined && shown?.file === latestFile.current) {
      shown.select(named.id, page, named.occurrence);
    }
  }, [traversals, page]);
  useSelectionAddress(place, opened.current === document && document?.file === file && ready ? { file, nodes, selected, occurrence } : undefined);
  useEffect(() => {
    if (!ready) {
      return;
    }
    previewSelection(current.current.preview, file, current.current.nodes, focus).select(selected, occurrence);
  }, [file, selected, occurrence, ready, focus, preview.url, nodes]);
  // A pick made anywhere but the canvas brings the node into view, as Desktop's
  // canvas does (previewRuntime.ts): the person cannot see where it is yet. A
  // click on the canvas never scrolls, since what was clicked is on screen. The
  // tick makes picking the same row again reveal it again. Declared after the
  // effect above so the frame hears the selection before the reveal.
  const [revealRequest, setRevealRequest] = useState<RevealRequest>();
  // Keyed on the request alone: a document turning ready, or another file opening,
  // must not replay an old pick. A request is only ever made while ready.
  useEffect(() => {
    if (revealRequest === undefined) {
      return;
    }
    current.current.preview.reveal(pathFor(revealRequest.id), revealRequest.occurrence, { replayOnLoad: false });
  }, [revealRequest]);
  const pick = (id: string, occurrence: number): boolean => {
    if (!id || !ready || !document?.select(id, page, occurrence)) {
      return false;
    }
    if (id !== selected && getPendingAsset()) {
      clearAssetRequest();
    }
    return true;
  };
  const select = (id: string, occurrence = 0) => {
    if (pick(id, occurrence)) {
      setRevealRequest((previous) => ({ id, occurrence, tick: (previous?.tick ?? 0) + 1 }));
    }
  };
  return {
    selected,
    select,
    selectFromCanvas: (id: string, occurrence = 0) => {
      pick(id, occurrence);
    },
    restore: () => previewSelection(preview, file, nodes, focus).select(selected, occurrence),
    hover: previewSelection(preview, file, nodes, focus).hover,
  };
}

function namedElement(place: StudioLocation | undefined, nodes: readonly ParserNode[]) {
  const named = place?.read().element;
  return named !== undefined && flatten(nodes).some((node) => node.id === named.id) ? named : undefined;
}

// Selection moves fast (arrow keys, a row of clicks), and browsers limit how often an
// address may change, so it is written once it rests.
const SELECTION_ADDRESS_DELAY_MS = 200;

function useSelectionAddress(
  place: StudioLocation | undefined,
  shown: { readonly file: string; readonly nodes: readonly ParserNode[]; readonly selected: string; readonly occurrence: number } | undefined,
) {
  const write = place?.write;
  const file = shown?.file;
  const selected = shown?.selected;
  const occurrence = shown?.occurrence ?? 0;
  const opening = shown !== undefined && shown.occurrence === 0 && openingSelection(shown.file, shown.nodes)?.id === shown.selected;
  useEffect(() => {
    // Nothing selected is also what a reconnecting document says: the address keeps its element.
    if (!selected) {
      return undefined;
    }
    const timer = setTimeout(() => {
      write?.((current) => {
        if (current.open.file !== file) {
          return current;
        }
        const { element: _element, ...rest } = current;
        // The element a file opens on needs no name.
        return opening ? rest : { ...rest, element: { id: selected, occurrence } };
      }, 'replace');
    }, SELECTION_ADDRESS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [write, file, selected, occurrence, opening]);
}

interface RevealRequest {
  readonly id: string;
  readonly occurrence: number;
  readonly tick: number;
}
