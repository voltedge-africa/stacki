import { isMobileEditor } from './mobileEditor';
import { ASTRO_CONTENT_ID, ASTRO_CONTENT_SOURCE } from '../../vendor/webstudio/shared/properties/astroContent';
import { listCmsConnections } from '../features/cms/cmsConnectionsClient';
import type { CmsSelection } from '../features/cms/CmsWorkspace';
import type { CmsLocation, EditorLocation } from '../features/project/editorLocation';
import type { HistoryWrite, StudioLocation } from '../features/project/studioRouter';
import { useStudioRole } from '../features/roles/useEditorRole';
import { canStudioPanel } from '../features/roles/roleStore';
import { can } from '../../vendor/webstudio/shared/properties/projectRoles';
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { onAssetRequest, type AssetRequest } from '../../vendor/webstudio/src/ui/assetPick';
import { followComponentPicks } from '../../vendor/webstudio/src/ui/componentPick';
import type { PreviewDevice } from '../../vendor/webstudio/src/features/preview/PreviewToolbar';
import type { Panel } from './EditorRail';
import { usePreviewDimensions } from '../../vendor/webstudio/src/features/preview/usePreviewSizing';
import type { VariableSelection } from '../../vendor/webstudio/src/ipc/variablesBridge';

// Editor chrome belongs to the app; source document connections switch independently.
export function useEditorView(place: StudioLocation) {
  const studioRole = useStudioRole();
  // The editing mode the editor's other parts read: Client mode without `page:layout`.
  const role = can(studioRole, 'page:layout') ? ('admin' as const) : ('client' as const);
  const { cms, setCms } = useCmsLocation(place);
  const dimensions = usePreviewDimensions();
  const device: PreviewDevice = place.location.device ?? 'desktop';
  const tab = place.location.tab ?? ('settings' as const);
  const { write } = place;
  // A device and an inspector tab change often: they replace the history entry.
  const setDevice = useCallback((next: PreviewDevice) => write((current) => withDevice(current, next), 'replace'), [write]);
  const setTab = useCallback((next: 'style' | 'settings') => write((current) => withTab(current, next), 'replace'), [write]);
  // The panel a location without one opens, decided once as the first state was.
  const [ordinary] = useState<Panel | undefined>(() => (isMobileEditor() ? undefined : 'navigator'));
  const panel = panelOf(place.location, ordinary);
  const writePanel = useCallback(
    (next: SetStateAction<Panel | undefined>, history: HistoryWrite) =>
      write((current) => withPanel(current, typeof next === 'function' ? next(panelOf(current, ordinary)) : next, ordinary), history),
    [write, ordinary],
  );
  // Choosing a panel is going somewhere; a panel the editor opens by itself is not.
  const setPanel = useCallback((next: SetStateAction<Panel | undefined>) => writePanel(next, 'push'), [writePanel]);
  const replacePanel = useCallback((next: SetStateAction<Panel | undefined>) => writePanel(next, 'replace'), [writePanel]);
  const [pick, setPick] = useState<AssetRequest>();
  const [variable, setVariable] = useState<VariableSelection>();
  const previous = useRef<Panel | undefined>('navigator');
  // An overlay pick (a CMS entry's image) is answered in a pop-up: the panels stay put.
  const overlay = useRef(false);
  useEffect(
    () =>
      onAssetRequest((request) => {
        setPick(request);
        const opened = request !== undefined;
        if (opened) {
          overlay.current = request.presentation === 'overlay';
        }
        if (overlay.current) {
          return;
        }
        replacePanel((current) => {
          if (opened) {
            previous.current = current;
            return 'assets';
          }
          return previous.current;
        });
      }),
    [replacePanel],
  );
  // A Switch component… from the page's frontmatter opens the Components panel to choose; a pick or a Cancel goes back
  // to the panel that was open, and leaving the panel for another ends it there (src/ui/componentPick.ts).
  useEffect(() => followComponentPicks<Panel | undefined>('components', setPanel), [setPanel]);
  return {
    role,
    studioRole,
    // The device buttons are on the canvas bar: without it the canvas is the ordinary fluid one.
    device: studioRole.editorOff.has('canvasBar') ? ('desktop' as const) : device,
    setDevice,
    // A device an app asks for: a pick, as the toolbar's button is (usePreviewSizing DesktopPick).
    pickDevice: (next: PreviewDevice) => {
      if (next === 'desktop') {
        dimensions.setDesktopPick('asked');
      }
      setDevice(next);
    },
    panel: canStudioPanel(studioRole, panel) ? panel : can(studioRole, 'panel:navigator') ? ('navigator' as const) : undefined,
    setPanel,
    replacePanel,
    place,
    tab: can(studioRole, 'panel:style') ? tab : ('settings' as const),
    setTab,
    pick,
    dimensions,
    cms,
    setCms,
    variable: can(studioRole, 'panel:variables') ? variable : undefined,
    setVariable,
  };
}

function panelOf(location: EditorLocation, ordinary: Panel | undefined): Panel | undefined {
  if (location.panel === undefined) {
    return ordinary;
  }
  return location.panel === 'closed' ? undefined : location.panel;
}

function withPanel(location: EditorLocation, next: Panel | undefined, ordinary: Panel | undefined): EditorLocation {
  const { panel: _panel, ...rest } = location;
  return next === ordinary ? rest : { ...rest, panel: next ?? 'closed' };
}

function withDevice(location: EditorLocation, next: PreviewDevice): EditorLocation {
  const { device: _device, ...rest } = location;
  return next === 'desktop' ? rest : { ...rest, device: next };
}

function withTab(location: EditorLocation, next: 'style' | 'settings'): EditorLocation {
  const { tab: _tab, ...rest } = location;
  return next === 'style' ? { ...rest, tab: next } : rest;
}

// The CMS collection or entry that is open, restored from the location. The URL holds ids
// only, so the selection the panel made (with its titles and connection) is kept beside it
// and used while the two name the same place.
function cmsLocationOf(selection: CmsSelection): CmsLocation {
  if (selection.kind !== 'remote') {
    return selection;
  }
  const { connection, collection, item, mode } = selection.selection;
  return { kind: 'remote', connection: connection.id, collection, ...(item === undefined ? {} : { item: item.id }), settings: mode === 'settings' };
}

function useCmsLocation(place: StudioLocation) {
  // A ref, so that the render the new URL causes already has the selection that wrote it.
  const held = useRef<CmsSelection>();
  const [, setRevision] = useState(0);
  const hold = useCallback((selection: CmsSelection | undefined) => {
    held.current = selection;
    setRevision((revision) => revision + 1);
  }, []);
  const wanted = place.location.cms;
  const matches = held.current !== undefined && sameCms(cmsLocationOf(held.current), wanted);
  const cms = matches ? held.current : restoredCms(wanted);
  const { write } = place;
  // A saved connection is read from the server before its collection can show.
  useEffect(() => {
    if (matches || wanted?.kind !== 'remote' || wanted.connection === ASTRO_CONTENT_ID) {
      return undefined;
    }
    let active = true;
    const forget = () => write(withoutCms, 'replace');
    void listCmsConnections('studio').then(
      (list) => {
        const connection = list.connections.find((entry) => entry.id === wanted.connection);
        if (!active) {
          return;
        }
        if (connection === undefined) {
          forget();
        } else {
          hold({ kind: 'remote', selection: remoteSelection(connection, wanted) });
        }
      },
      () => {
        // A role without connections, or a server that cannot list them: the panel's list shows.
        if (active) {
          forget();
        }
      },
    );
    return () => {
      active = false;
    };
  }, [matches, wanted, write, hold]);
  const setCms = (selection: CmsSelection | undefined) => {
    hold(selection);
    write((current) => (selection === undefined ? withoutCms(current) : { ...current, cms: cmsLocationOf(selection) }), 'push');
  };
  return { cms, setCms };
}

type RemoteLocation = Extract<CmsLocation, { kind: 'remote' }>;
type RemoteSelection = Extract<CmsSelection, { kind: 'remote' }>['selection'];

function remoteSelection(connection: RemoteSelection['connection'], at: RemoteLocation): RemoteSelection {
  return {
    connection,
    collection: at.collection,
    // The id stands in for the title until the panel reads the entry (as studioDataHomes.ts does).
    item: at.item === undefined ? undefined : { id: at.item, title: at.item },
    ...(at.settings ? { mode: 'settings' as const } : {}),
  };
}

// What can be shown without asking the server.
function restoredCms(wanted: CmsLocation | undefined): CmsSelection | undefined {
  if (wanted === undefined || wanted.kind !== 'remote') {
    return wanted;
  }
  return wanted.connection === ASTRO_CONTENT_ID ? { kind: 'remote', selection: remoteSelection(ASTRO_CONTENT_SOURCE, wanted) } : undefined;
}

function sameCms(left: CmsLocation, right: CmsLocation | undefined): boolean {
  if (right === undefined) {
    return false;
  }
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([key, value]) => Reflect.get(right, key) === value);
}

function withoutCms(location: EditorLocation): EditorLocation {
  const { cms: _cms, ...rest } = location;
  return rest;
}
