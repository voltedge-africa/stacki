// What the editor hands the server before its page process is let go, and takes back in the page that replaces it
// (src/features/pageRest). The record crosses the socket both ways, so it is parsed on both sides.
//
// Nothing here is capped (AGENTS.md rule 11): an undo history and a picture of a long page are as large as they are,
// which is why these parsers are their own and not the bounded ones of shared/core/boundary.ts.
//
// The record holds only what a new page can restore exactly. Whatever it cannot (a terminal's screen, text typed and not
// saved) keeps the editor from resting instead, so there is no field for it.
import { toArray, toRecord } from '../core/record';
import { toDigest, type Digest } from '../core/brand';
import { parseMessageRef, type MessageRef } from '../core/i18n/messageReference';
import type { SourceEdit } from '../engine/intent';
import { parseInverse } from './pageSave';
import { parseStoredStep, type StoredStep } from './storedStep';

/** One applied write of an undo step: the bytes it left and the edits that take it back. */
interface RestWrite {
  readonly checksum: Digest;
  readonly inverse: readonly SourceEdit[];
}

/** One undo step: the open page's writes (and the files made with them), or a change recorded as data. */
export type RestStep =
  | { readonly kind: 'edits'; readonly applied: readonly RestWrite[]; readonly label: string | undefined; readonly files: StoredStep | undefined }
  | { readonly kind: 'command'; readonly step: StoredStep; readonly label: string | undefined; readonly labelRef: MessageRef | undefined };

interface RestHistory {
  readonly past: readonly RestStep[];
  readonly future: readonly RestStep[];
}

/** A node by where it stands in the page's tree, which a fresh parse keeps; handles are a page's own. */
export type RestSelection = { readonly kind: 'named'; readonly id: string } | { readonly kind: 'path'; readonly indexes: readonly number[] };

interface RestPage {
  /** Project-relative. */
  readonly file: string;
  /** The address the editor showed. */
  readonly route: string;
}

export interface RestView {
  readonly leftTab: string | undefined;
  readonly rightTab: 'style' | 'settings';
  readonly device: string;
  readonly customWidth: number | undefined;
  readonly customHeight: number | undefined;
  /** Navigator rows a person opened or closed, by node path. */
  readonly navigator: readonly { readonly indexes: readonly number[]; readonly collapsed: boolean }[];
  /** What panels keep under their own names (src/lib/keptState.ts), each read back by the panel that kept it. */
  readonly kept: readonly { readonly name: string; readonly value: unknown }[];
  /** Where each scrolled region stood, named by its place in the document. */
  readonly scrolls: readonly { readonly path: string; readonly top: number; readonly left: number }[];
}

export interface RestBlock {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** A CSS colour as the engine computed it. */
  readonly color: string;
}

/** What the resting document shows: the chrome as plain blocks, and the canvas's picture where it stood. */
export interface RestStill {
  readonly background: string;
  readonly blocks: readonly RestBlock[];
  readonly canvas: (Omit<RestBlock, 'color'> & { readonly picture: string | undefined }) | undefined;
}

export interface RestRecord {
  readonly projectPath: string;
  readonly page: RestPage | undefined;
  readonly selection: RestSelection | undefined;
  readonly history: RestHistory;
  readonly view: RestView;
  readonly still: RestStill;
}

function fields(input: unknown): Readonly<Record<string, unknown>> {
  const value = toRecord(input);
  if (value === undefined) {
    throw new Error('RestRecord: expected an object');
  }
  return value;
}

function items<T>(input: unknown, parse: (item: unknown) => T): T[] {
  const value = toArray(input);
  if (value === undefined) {
    throw new Error('RestRecord: expected an array');
  }
  return value.map(parse);
}

function words(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('RestRecord: expected a string');
  }
  return input;
}

function amount(input: unknown): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    throw new Error('RestRecord: expected a number');
  }
  return input;
}

function maybe<T>(input: unknown, parse: (item: unknown) => T): T | undefined {
  return input === undefined ? undefined : parse(input);
}

function messageReference(input: unknown): MessageRef {
  const parsed = parseMessageRef(input);
  if (!parsed.ok) {
    throw new Error(parsed.error.message);
  }
  return parsed.value;
}

function parseStep(input: unknown): RestStep {
  const step = fields(input);
  if (step['kind'] === 'command') {
    return {
      kind: 'command',
      step: parseStoredStep(step['step']),
      label: maybe(step['label'], words),
      labelRef: maybe(step['labelRef'], messageReference),
    };
  }
  if (step['kind'] !== 'edits') {
    throw new Error('RestRecord: unknown step');
  }
  const applied = items(step['applied'], (item) => {
    const write = fields(item);
    return { checksum: toDigest(words(write['checksum'])), inverse: parseInverse(write['inverse']) };
  });
  return { kind: 'edits', applied, label: maybe(step['label'], words), files: maybe(step['files'], parseStoredStep) };
}

function parseSelection(input: unknown): RestSelection {
  const selection = fields(input);
  if (selection['kind'] === 'named') {
    return { kind: 'named', id: words(selection['id']) };
  }
  if (selection['kind'] === 'path') {
    return { kind: 'path', indexes: items(selection['indexes'], amount) };
  }
  throw new Error('RestRecord: unknown selection');
}

function parsePage(input: unknown): RestPage {
  const page = fields(input);
  return { file: words(page['file']), route: words(page['route']) };
}

function parseView(input: unknown): RestView {
  const view = fields(input);
  const rightTab = view['rightTab'];
  if (rightTab !== 'style' && rightTab !== 'settings') {
    throw new Error('RestRecord: unknown right tab');
  }
  return {
    leftTab: maybe(view['leftTab'], words),
    rightTab,
    device: words(view['device']),
    customWidth: maybe(view['customWidth'], amount),
    customHeight: maybe(view['customHeight'], amount),
    navigator: items(view['navigator'], (item) => {
      const row = fields(item);
      return { indexes: items(row['indexes'], amount), collapsed: row['collapsed'] === true };
    }),
    kept: items(view['kept'], (item) => {
      const value = fields(item);
      return { name: words(value['name']), value: value['value'] };
    }),
    scrolls: items(view['scrolls'], (item) => {
      const scroll = fields(item);
      return { path: words(scroll['path']), top: amount(scroll['top']), left: amount(scroll['left']) };
    }),
  };
}

function rectangle(input: unknown): Omit<RestBlock, 'color'> {
  const value = fields(input);
  return { x: amount(value['x']), y: amount(value['y']), width: amount(value['width']), height: amount(value['height']) };
}

function parseStill(input: unknown): RestStill {
  const still = fields(input);
  return {
    background: words(still['background']),
    blocks: items(still['blocks'], (item) => ({ ...rectangle(item), color: words(fields(item)['color']) })),
    canvas: maybe(still['canvas'], (item) => ({ ...rectangle(item), picture: maybe(fields(item)['picture'], words) })),
  };
}

export function parseRestRecord(input: unknown): RestRecord {
  const record = fields(input);
  const history = fields(record['history']);
  return {
    projectPath: words(record['projectPath']),
    page: maybe(record['page'], parsePage),
    selection: maybe(record['selection'], parseSelection),
    history: { past: items(history['past'], parseStep), future: items(history['future'], parseStep) },
    view: parseView(record['view']),
    still: parseStill(record['still']),
  };
}

/** A page session's own key: it names the record in the resting address and in the address that returns. */
export function parseRestId(input: unknown): string {
  if (typeof input !== 'string' || !/^[0-9a-f-]{16,64}$/.test(input)) {
    throw new Error('RestRecord: not a rest id');
  }
  return input;
}
