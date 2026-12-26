import { useEffect, useRef, useState } from 'react';
import { addressHistoryFor, pageAddressHost } from './pageAddress';
import { canvasRouteFor, chooseTemplateEntry, isTemplateFile, useCanvasRoute, useTemplateEntries } from '../pages/templateEntryStore';
import { openLocation, previewFileOf, resolveLocation, type EditorLocation, type KnownFiles } from './editorLocation';
import type { StudioLocation } from './studioRouter';
import { routeFor } from './projectClient';
import { useStudioRole } from '../roles/useEditorRole';
import { can } from '../../../vendor/webstudio/shared/properties/projectRoles';
import type { Peer } from '../collaboration/presence';
import type { FollowTarget } from '../collaboration/useCollaborators';
import { clearAssetRequest, getPendingAsset } from '../../../vendor/webstudio/src/ui/assetPick';

export interface ComponentFocus {
  readonly path: string;
  readonly occurrence: number;
}
export type OpenFile = (file: string, focus?: ComponentFocus) => void;

export function useEditorNavigation(place: StudioLocation, project: KnownFiles | undefined) {
  // Opening a component's own file needs `component:edit` (shared/properties/projectRoles.ts).
  const role = can(useStudioRole(), 'component:edit') ? 'admin' : 'client';
  const [host] = useState(pageAddressHost);
  const location = useArrivedLocation(place, project);
  useLocationEntry(place);
  const file = location.open.file;
  const previewFile = previewFileOf(location);
  const focus = location.open.kind === 'source' ? location.open.focus : undefined;
  const [followTarget, setFollowTarget] = useState<FollowTarget>();
  useEffect(() => {
    if (role === 'client' && file.endsWith('.astro') && !file.startsWith('src/pages/')) {
      place.write((current) => openedLocation(current, previewFile, undefined), 'replace');
      setFollowTarget(undefined);
    }
  }, [role, file, previewFile, place]);
  const open: OpenFile = (file, focus) => {
    if (role === 'client' && file.endsWith('.astro') && !file.startsWith('src/pages/')) {
      return;
    }
    clearPendingAsset();
    setFollowTarget(undefined);
    // The preview frame's own navigation already made the history entry (pageAddress.ts).
    const framed = host === undefined && isCanvasPage(file) ? addressHistoryFor(canvasRouteFor(file) ?? routeFor(file)) : 'push';
    place.write((current) => openedLocation(current, file, focus), framed);
  };
  usePageAddress(host, previewFile, open);
  useEntryAddress(place, host, previewFile);
  const follow = (peer: Peer) => {
    if (role === 'client' && peer.file.endsWith('.astro') && !peer.file.startsWith('src/pages/')) {
      return;
    }
    clearPendingAsset();
    place.write((current) => {
      const { entry: _entry, element: _element, ...rest } = current;
      return { ...rest, open: openLocation(peer.file, peer.page) };
    }, 'push');
    setFollowTarget({ ...peer, request: Date.now() });
  };
  return { file, previewFile, focus, followTarget, open, follow };
}
/**
 * The location with `file` open. A component keeps the canvas on the page it shows. The
 * selected element and the template entry belong to the file and page they were made on.
 */
export function openedLocation(current: EditorLocation, file: string, focus: ComponentFocus | undefined): EditorLocation {
  const open = openLocation(file, previewFileOf(current), focus);
  const { entry, element, ...rest } = current;
  return {
    ...rest,
    open,
    ...(entry === undefined || previewFileOf(current) !== previewFileOf({ open }) ? {} : { entry }),
    ...(element === undefined || current.open.file !== file ? {} : { element }),
  };
}
/** The location, held to the project when it came from the URL rather than from the editor. */
function useArrivedLocation(place: StudioLocation, project: KnownFiles | undefined): EditorLocation {
  const checked = useRef<number>();
  const unchecked = project !== undefined && checked.current !== place.traversals;
  const location = unchecked ? resolveLocation(place.location, project) : place.location;
  useEffect(() => {
    if (unchecked) {
      checked.current = place.traversals;
      place.write((current) => resolveLocation(current, project), 'replace');
    }
  });
  return location;
}
/** Shows the template entry the location names, on the first load and after Back or Forward. */
function useLocationEntry(place: StudioLocation) {
  useState(() => chooseLocationEntry(place.read()));
  useEffect(() => place.onTraversal(() => chooseLocationEntry(place.read())), [place]);
}
function chooseLocationEntry(location: EditorLocation) {
  const file = previewFileOf(location);
  if (location.entry !== undefined && isTemplateFile(file)) {
    chooseTemplateEntry(file, location.entry);
  }
}
/** Writes the template entry the canvas shows into the location. */
function useEntryAddress(place: StudioLocation, host: ReturnType<typeof pageAddressHost>, previewFile: string) {
  const template = useTemplateEntries(previewFile);
  const route = template?.route;
  const entry = place.location.entry;
  const latest = useRef(template);
  latest.current = template;
  useEffect(() => {
    if (route === undefined || route === place.read().entry) {
      return;
    }
    // Going from one of the template's entries to another is a new place; naming the first one is not.
    const state = latest.current?.state;
    const picked = state?.kind === 'ready' && state.value.entries.some((item) => item.route === place.read().entry);
    const framed = host === undefined ? addressHistoryFor(route) : 'push';
    place.write((current) => ({ ...current, entry: route }), picked && framed === 'push' ? 'push' : 'replace');
  }, [place, host, previewFile, route, entry]);
}
/** Tells the host each page (and template entry) the canvas shows, and opens the ones it names on back and forward. */
function usePageAddress(host: ReturnType<typeof pageAddressHost>, previewFile: string, open: OpenFile) {
  const latestOpen = useRef(open);
  latestOpen.current = open;
  // Read only: the canvas reads a template's entries; until one is chosen there is no address.
  const route = useCanvasRoute(previewFile, false);
  useEffect(() => {
    if (route !== undefined) {
      host?.opened(previewFile, route, addressHistoryFor(route));
    }
  }, [host, previewFile, route]);
  useEffect(
    () =>
      host?.listen((file, entry) => {
        if (entry !== undefined && isTemplateFile(file)) {
          chooseTemplateEntry(file, entry);
        }
        latestOpen.current(file);
      }),
    [host],
  );
}
function clearPendingAsset() {
  if (getPendingAsset()) {
    clearAssetRequest();
  }
}
import { isCanvasPage } from '../../../vendor/webstudio/shared/properties/defaultsCanvas';
