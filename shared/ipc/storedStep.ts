// An undo step as data: what a page that was let go needs to take a change back, or make it again, without the
// function that was recorded with it (src/app/model/storedSteps runs it). Most steps are bridge calls, so the data is
// the calls; the rest carry what their one piece of logic reads.
//
// A call's payload is left unparsed here: its own channel's parser (ipcPayloads.ts) reads it before it is sent, which is
// the one definition of what that channel takes. Nothing is capped (AGENTS.md rule 11).
import { LIMITS } from '../core/limits';
import { toArray, toRecord } from '../core/record';

const STEP_CHANNELS = [
  'apps:files',
  'apps:storageSet',
  'assets:move',
  'assets:rename',
  'cms:editConstants',
  'cms:write',
  'component:revertRename',
  'config:revert',
  'content:remoteEdit',
  'css:renameVariables',
  'files:rename',
  'files:transfer',
  'fonts:revert',
  'lintAudits:revert',
  'packages:start',
  'page:revertSettings',
  'project:writeMetadata',
  'redirects:revert',
  'seo:revert',
  'style:restoreSelectors',
  'style:writeFile',
  'trace:revert',
] as const;

export type StepChannel = (typeof STEP_CHANNELS)[number];

export interface StoredCall {
  readonly channel: StepChannel;
  readonly payload: unknown;
}

/** Pages a step moved or removed: the canvas follows the one it shows. Names are relative to src/pages. */
export interface PageFollow {
  readonly moves: readonly { readonly from: string; readonly to: string }[];
  /** The page to show again after an undo, and after a redo, when the one on screen is gone. */
  readonly back: string | undefined;
  readonly forward: string | undefined;
}

interface ComponentTarget {
  readonly kind: string;
  readonly path: string;
}

interface StoredSheet {
  readonly path: string;
  readonly rel: string;
  readonly before: string;
  readonly after: string;
}

interface StoredHunks {
  readonly path: string;
  /** Each applied write as `parseInverse` reads it, with the checksum it left. */
  readonly applied: readonly { readonly checksum: string; readonly inverse: unknown }[];
}

export type StoredStep =
  | { readonly kind: 'calls'; readonly undo: readonly StoredCall[]; readonly redo: readonly StoredCall[]; readonly follow: PageFollow | undefined }
  /** A burst joined into one step: undone as its first was, redone as its last was. */
  | { readonly kind: 'folded'; readonly first: StoredStep; readonly last: StoredStep }
  /** The two halves of a page step's files, made in this order (componentCreation.ts sequencedFiles). */
  | { readonly kind: 'sequence'; readonly first: StoredStep; readonly second: StoredStep }
  | { readonly kind: 'propertyBatch'; readonly token: string }
  /** A source file's text, written only while it holds the other one. */
  | { readonly kind: 'sourceText'; readonly projectPath: string; readonly rel: string; readonly before: string; readonly after: string }
  | { readonly kind: 'componentRemoval'; readonly projectPath: string; readonly target: ComponentTarget; readonly token: string }
  | { readonly kind: 'componentDuplicate'; readonly projectPath: string; readonly target: ComponentTarget; readonly copy: ComponentTarget }
  | {
      readonly kind: 'createdComponent';
      readonly projectPath: string;
      /** The `component:create` payload that made it, which makes it again. */
      readonly input: unknown;
      readonly path: string;
      readonly rel: string;
      readonly folders: readonly string[];
      readonly checksum: string;
      readonly onDisk: boolean;
    }
  /** The breakpoints as their file's text, and the journal of the sources rewritten with them, if any were. */
  | { readonly kind: 'breakpoints'; readonly projectPath: string; readonly before: string; readonly after: string; readonly journalId: string | undefined }
  /** A comment pin's removal: the pin and its images' data as they were (src/features/ai/pins/pinStore.ts). */
  | { readonly kind: 'pinRemoval'; readonly projectPath: string; readonly pin: unknown; readonly images: readonly (readonly [string, string])[] }
  | { readonly kind: 'movedSheets'; readonly sheets: readonly StoredSheet[] }
  | { readonly kind: 'hunks'; readonly files: readonly StoredHunks[] }
  | {
      readonly kind: 'contentField';
      readonly projectPath: string;
      readonly collection: string;
      readonly id: string;
      readonly file: string;
      readonly fields: readonly string[];
      readonly before: string;
      readonly after: string;
    }
  | {
      readonly kind: 'dynamicData';
      readonly projectPath: string;
      readonly rel: string;
      readonly name: string;
      readonly file: string;
      /** The JSON of the planned step's pointer and of the edits each direction writes (dynamicPropWrite.ts). */
      readonly pointer: unknown;
      readonly undo: unknown;
      readonly redo: unknown;
    };

export function storedCalls(undo: readonly StoredCall[], redo: readonly StoredCall[], follow: PageFollow | undefined = undefined): StoredStep {
  return { kind: 'calls', undo, redo, follow };
}

export function storedCall(channel: StepChannel, payload: unknown): StoredCall {
  return { channel, payload };
}

/** One token a channel reverts in both directions, as most server-held undo steps are. */
export function storedRevert(channel: StepChannel, payload: Readonly<Record<string, unknown>>, follow: PageFollow | undefined = undefined): StoredStep {
  return storedCalls([storedCall(channel, { ...payload, direction: 'undo' })], [storedCall(channel, { ...payload, direction: 'redo' })], follow);
}

export function foldStored(earlier: StoredStep, later: StoredStep): StoredStep {
  return { kind: 'folded', first: earlier.kind === 'folded' ? earlier.first : earlier, last: later.kind === 'folded' ? later.last : later };
}

function fields(input: unknown): Readonly<Record<string, unknown>> {
  const value = toRecord(input);
  if (value === undefined) {
    throw new Error('StoredStep: expected an object');
  }
  return value;
}

function items<T>(input: unknown, parse: (item: unknown) => T): T[] {
  const value = toArray(input);
  if (value === undefined) {
    throw new Error('StoredStep: expected an array');
  }
  return value.map(parse);
}

function words(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('StoredStep: expected a string');
  }
  return input;
}

function maybeWords(input: unknown): string | undefined {
  return input === undefined ? undefined : words(input);
}

function parseCall(input: unknown): StoredCall {
  const call = fields(input);
  const channel = STEP_CHANNELS.find((known) => known === call['channel']);
  if (channel === undefined) {
    throw new Error('StoredStep: not a channel a step may call');
  }
  return { channel, payload: call['payload'] };
}

function parseFollow(input: unknown): PageFollow {
  const follow = fields(input);
  return {
    moves: items(follow['moves'], (item) => ({ from: words(fields(item)['from']), to: words(fields(item)['to']) })),
    back: maybeWords(follow['back']),
    forward: maybeWords(follow['forward']),
  };
}

function parseTarget(input: unknown): ComponentTarget {
  const target = fields(input);
  return { kind: words(target['kind']), path: words(target['path']) };
}

// A step's parts are steps, a few kinds deep: `foldStored` keeps a burst flat, so no history makes this deeper.
export function parseStoredStep(input: unknown, depth = 0): StoredStep {
  if (depth > LIMITS.treeDepthMax) {
    throw new Error('StoredStep: nested deeper than any step is made');
  }
  const step = fields(input);
  switch (step['kind']) {
    case 'calls':
      return {
        kind: 'calls',
        undo: items(step['undo'], parseCall),
        redo: items(step['redo'], parseCall),
        follow: step['follow'] === undefined ? undefined : parseFollow(step['follow']),
      };
    case 'folded':
      return { kind: 'folded', first: parseStoredStep(step['first'], depth + 1), last: parseStoredStep(step['last'], depth + 1) };
    case 'sequence':
      return { kind: 'sequence', first: parseStoredStep(step['first'], depth + 1), second: parseStoredStep(step['second'], depth + 1) };
    case 'sourceText':
      return {
        kind: 'sourceText',
        projectPath: words(step['projectPath']),
        rel: words(step['rel']),
        before: words(step['before']),
        after: words(step['after']),
      };
    case 'propertyBatch':
      return { kind: 'propertyBatch', token: words(step['token']) };
    case 'componentRemoval':
      return { kind: 'componentRemoval', projectPath: words(step['projectPath']), target: parseTarget(step['target']), token: words(step['token']) };
    case 'componentDuplicate':
      return { kind: 'componentDuplicate', projectPath: words(step['projectPath']), target: parseTarget(step['target']), copy: parseTarget(step['copy']) };
    case 'createdComponent':
      return {
        kind: 'createdComponent',
        projectPath: words(step['projectPath']),
        input: step['input'],
        path: words(step['path']),
        rel: words(step['rel']),
        folders: items(step['folders'], words),
        checksum: words(step['checksum']),
        onDisk: step['onDisk'] === true,
      };
    case 'breakpoints':
      return {
        kind: 'breakpoints',
        projectPath: words(step['projectPath']),
        before: words(step['before']),
        after: words(step['after']),
        journalId: maybeWords(step['journalId']),
      };
    case 'pinRemoval':
      return {
        kind: 'pinRemoval',
        projectPath: words(step['projectPath']),
        pin: step['pin'],
        images: items(step['images'], (item): [string, string] => {
          const pair = items(item, words);
          return [words(pair[0]), words(pair[1])];
        }),
      };
    case 'movedSheets':
      return {
        kind: 'movedSheets',
        sheets: items(step['sheets'], (item) => {
          const sheet = fields(item);
          return { path: words(sheet['path']), rel: words(sheet['rel']), before: words(sheet['before']), after: words(sheet['after']) };
        }),
      };
    case 'hunks':
      return {
        kind: 'hunks',
        files: items(step['files'], (item) => {
          const file = fields(item);
          const applied = items(file['applied'], (write) => ({ checksum: words(fields(write)['checksum']), inverse: fields(write)['inverse'] }));
          return { path: words(file['path']), applied };
        }),
      };
    case 'contentField':
      return {
        kind: 'contentField',
        projectPath: words(step['projectPath']),
        collection: words(step['collection']),
        id: words(step['id']),
        file: words(step['file']),
        fields: items(step['fields'], words),
        before: words(step['before']),
        after: words(step['after']),
      };
    case 'dynamicData':
      return {
        kind: 'dynamicData',
        projectPath: words(step['projectPath']),
        rel: words(step['rel']),
        name: words(step['name']),
        file: words(step['file']),
        pointer: step['pointer'],
        undo: step['undo'],
        redo: step['redo'],
      };
    default:
      throw new Error('StoredStep: unknown kind');
  }
}
