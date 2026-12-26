// Where a person is in Studio, and the `/studio` search parameters that say so. The URL is
// untrusted input: every value is checked for shape and length here, once, and anything
// malformed is dropped so the editor falls back to its ordinary place. Whether a named
// file exists is only known once the project is read (`resolveLocation`).
import { isCanvasPage, isDefaultsCanvas } from '../../../vendor/webstudio/shared/properties/defaultsCanvas';
import type { Panel } from '../../app/EditorRail';

export const HOME_FILE = 'src/pages/index.astro';

/** Which file is open. A source file (a component) is edited over the page the canvas keeps showing. */
export type OpenLocation =
  | { readonly kind: 'page'; readonly file: string }
  | { readonly kind: 'source'; readonly file: string; readonly page: string; readonly focus?: ComponentFocusLocation };

export interface ComponentFocusLocation {
  readonly path: string;
  readonly occurrence: number;
}

export type CmsLocation =
  | { readonly kind: 'data'; readonly rel: string; readonly settings: boolean }
  | { readonly kind: 'content'; readonly name: string }
  | {
      readonly kind: 'remote';
      readonly connection: string;
      readonly collection: string;
      readonly item?: string;
      readonly settings: boolean;
    };

export interface EditorLocation {
  readonly open: OpenLocation;
  /** The entry a template page shows on the canvas, as its route. */
  readonly entry?: string;
  /** Absent: the editor's ordinary panel (the Navigator, or none on a phone). */
  readonly panel?: Panel | 'closed';
  /** Absent: Settings. */
  readonly tab?: 'style';
  /** Absent: Desktop. */
  readonly device?: string;
  readonly element?: { readonly id: string; readonly occurrence: number };
  readonly cms?: CmsLocation;
}

/** The search parameters of `/studio`, all strings. */
export type EditorSearch = Readonly<Partial<Record<(typeof SEARCH_KEYS)[number], string>>>;
const SEARCH_KEYS = ['file', 'page', 'at', 'nth', 'entry', 'panel', 'tab', 'device', 'el', 'occ', 'cms', 'source', 'collection', 'item'] as const;

// Every panel, so that adding one to the rail without naming it here fails to compile.
const PANELS: Readonly<Record<Panel, true>> = {
  pages: true,
  navigator: true,
  properties: true,
  components: true,
  assets: true,
  collections: true,
  variables: true,
  code: true,
  history: true,
  apps: true,
  ai: true,
  projectSettings: true,
};

// Bounds on a URL, which comes from outside the project; none of them limits project content.
const PATH_LENGTH_MAX = 1000;
const ID_LENGTH_MAX = 4000;
const NAME_LENGTH_MAX = 200;
const OCCURRENCE_MAX = 1_000_000;

export function parseEditorLocation(input: unknown): EditorLocation {
  const search = typeof input === 'object' && input !== null ? input : {};
  const value = (key: (typeof SEARCH_KEYS)[number], lengthMax: number): string | undefined => {
    const found: unknown = Reflect.get(search, key);
    if (typeof found !== 'string' || found.length === 0 || found.length > lengthMax) {
      return undefined;
    }
    // Control characters are never part of a path, a name or an id.
    return /\p{Cc}/u.test(found) ? undefined : found;
  };
  const open = parseOpen(value);
  const entry = parseRoute(value('entry', PATH_LENGTH_MAX));
  const panel = parsePanel(value('panel', NAME_LENGTH_MAX));
  const device = parseDevice(value('device', NAME_LENGTH_MAX));
  const id = value('el', ID_LENGTH_MAX);
  const element = id !== undefined && /^[\w.-]+$/.test(id) ? { id, occurrence: parseCount(value('occ', NAME_LENGTH_MAX)) } : undefined;
  const cms = parseCms(value);
  return {
    open,
    ...(entry === undefined ? {} : { entry }),
    ...(panel === undefined ? {} : { panel }),
    ...(value('tab', NAME_LENGTH_MAX) === 'style' ? { tab: 'style' as const } : {}),
    ...(device === undefined ? {} : { device }),
    ...(element === undefined ? {} : { element }),
    ...(cms === undefined ? {} : { cms }),
  };
}

/** The shortest search that names the location: a default is left out. */
export function searchOf(location: EditorLocation): EditorSearch {
  const { open, entry, panel, tab, device, element, cms } = location;
  const focus = open.kind === 'source' ? open.focus : undefined;
  return {
    ...(open.file === HOME_FILE ? {} : { file: open.file }),
    ...(open.kind === 'source' && open.page !== HOME_FILE ? { page: open.page } : {}),
    ...(focus === undefined ? {} : { at: focus.path, ...(focus.occurrence === 0 ? {} : { nth: String(focus.occurrence) }) }),
    ...(entry === undefined ? {} : { entry }),
    ...(panel === undefined ? {} : { panel }),
    ...(tab === undefined ? {} : { tab }),
    ...(device === undefined ? {} : { device }),
    ...(element === undefined ? {} : { el: element.id, ...(element.occurrence === 0 ? {} : { occ: String(element.occurrence) }) }),
    ...(cms === undefined ? {} : cmsSearch(cms)),
  };
}

/** The router's `validateSearch`: untrusted parameters in, the canonical ones out. */
export function validateEditorSearch(input: Record<string, unknown>): EditorSearch {
  return searchOf(parseEditorLocation(input));
}

export function parseSearchString(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}

/** A query string that keeps paths readable: `/` and `:` need no escaping in a query. */
export function stringifySearch(search: Readonly<Record<string, unknown>>): string {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === 'string') {
      parameters.set(key, value);
    }
  }
  const text = parameters.toString().replaceAll('%2F', '/').replaceAll('%3A', ':');
  return text === '' ? '' : `?${text}`;
}

/** The file the canvas shows at this location. */
export function previewFileOf(location: EditorLocation): string {
  return location.open.kind === 'page' ? location.open.file : location.open.page;
}

/** The open file and the canvas page, as one value: a canvas page is its own preview. */
export function openLocation(file: string, page: string, focus?: ComponentFocusLocation): OpenLocation {
  return isCanvasPage(file) ? { kind: 'page', file } : { kind: 'source', file, page, ...(focus === undefined ? {} : { focus }) };
}

export interface KnownFiles {
  readonly pages: readonly string[];
  readonly components: readonly { readonly file: string }[];
  readonly collections: readonly string[];
}

/**
 * A location that arrived from the URL (a load, a link, Back or Forward), held to the
 * project: a file it does not have opens the home page. A dragged canvas width is not in
 * the URL, so its `custom` device cannot be restored either.
 */
export function resolveLocation(location: EditorLocation, project: KnownFiles): EditorLocation {
  const { open, device, ...rest } = location;
  const kept = device === undefined || device === 'custom' ? {} : { device };
  const known = (file: string) => project.pages.includes(file) || project.collections.includes(file) || project.components.some((item) => item.file === file);
  const page = open.kind === 'source' && !project.pages.includes(open.page) ? HOME_FILE : undefined;
  if (open.file !== HOME_FILE && !known(open.file)) {
    const { entry: _entry, element: _element, ...place } = rest;
    return { ...place, ...kept, open: { kind: 'page', file: HOME_FILE } };
  }
  return { ...rest, ...kept, open: open.kind === 'source' && page !== undefined ? { ...open, page } : open };
}

type Read = (key: (typeof SEARCH_KEYS)[number], lengthMax: number) => string | undefined;

function parseOpen(value: Read): OpenLocation {
  const file = parseFile(value('file', PATH_LENGTH_MAX)) ?? HOME_FILE;
  const named = parseFile(value('page', PATH_LENGTH_MAX));
  const page = named !== undefined && isCanvasPage(named) ? named : HOME_FILE;
  const path = value('at', ID_LENGTH_MAX);
  return openLocation(file, page, path === undefined ? undefined : { path, occurrence: parseCount(value('nth', NAME_LENGTH_MAX)) });
}

// A project-relative file the editor can open: inside the sources, with no way out of them.
function parseFile(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (isDefaultsCanvas(value)) {
    return value;
  }
  const segments = value.split('/');
  const inside = segments[0] === 'src' || segments[0] === 'node_modules';
  const clean = segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  return inside && clean && segments.length > 1 && !/[\\|]/.test(value) ? value : undefined;
}

// A site path, never a protocol-relative URL.
function parseRoute(value: string | undefined): string | undefined {
  return value?.startsWith('/') && !value.startsWith('//') ? value : undefined;
}

function parsePanel(value: string | undefined): Panel | 'closed' | undefined {
  if (value === 'closed') {
    return value;
  }
  return value !== undefined && isPanel(value) ? value : undefined;
}

function isPanel(value: string): value is Panel {
  return Object.hasOwn(PANELS, value);
}

// `canvas`, `custom` or a breakpoint's id. Desktop is the default, so it is not kept.
function parseDevice(value: string | undefined): string | undefined {
  return value !== undefined && value !== 'desktop' && /^[\w-]+$/.test(value) ? value : undefined;
}

function parseCount(value: string | undefined): number {
  const count = value !== undefined && /^\d+$/.test(value) ? Number(value) : 0;
  return count <= OCCURRENCE_MAX ? count : 0;
}

function parseCms(value: Read): CmsLocation | undefined {
  const kind = value('cms', NAME_LENGTH_MAX);
  const source = value('source', PATH_LENGTH_MAX);
  if (source === undefined) {
    return undefined;
  }
  if (kind === 'data' || kind === 'data-settings') {
    return source.split('/').includes('..') ? undefined : { kind: 'data', rel: source, settings: kind === 'data-settings' };
  }
  if (kind === 'content') {
    return { kind: 'content', name: source };
  }
  const collection = value('collection', PATH_LENGTH_MAX);
  if ((kind !== 'remote' && kind !== 'remote-settings') || collection === undefined) {
    return undefined;
  }
  const item = value('item', PATH_LENGTH_MAX);
  return { kind: 'remote', connection: source, collection, ...(item === undefined ? {} : { item }), settings: kind === 'remote-settings' };
}

function cmsSearch(cms: CmsLocation): EditorSearch {
  switch (cms.kind) {
    case 'data':
      return { cms: cms.settings ? 'data-settings' : 'data', source: cms.rel };
    case 'content':
      return { cms: 'content', source: cms.name };
    case 'remote':
      return {
        cms: cms.settings ? 'remote-settings' : 'remote',
        source: cms.connection,
        collection: cms.collection,
        ...(cms.item === undefined ? {} : { item: cms.item }),
      };
    default: {
      const exhaustive: never = cms;
      return exhaustive;
    }
  }
}
