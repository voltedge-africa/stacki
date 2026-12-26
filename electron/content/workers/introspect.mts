// Turns a loaded content config into a manifest the editor can work from:
// one record per collection saying where its entries live, whether they can be
// edited at all, and what shape each one has.
//
// The shape is emitted as JSON Schema, which zod produces itself — so the
// constraints an editor has to honour (lengths, ranges, patterns, enums,
// defaults, optionality, unions, recursion) arrive as data rather than as
// something we re-derive from the source. Three things JSON Schema has no way
// to say are stamped on by the override hook below: which strings are really
// dates, which are references, and which values pass through a transform on
// the way in — the last one being the difference between what the file holds
// and what an entry holds.
import { z } from 'astro/zod';
import { LOADER, PARSER, plainDescriptor } from './stubAstroLoaders.mts';
import { hasCrossFieldChecks, isObject, toJsonSchema, withMetadata } from './schemaTools.mts';

// Only these carry a body; the same loader over .json or .yaml does not.
const BODY_EXT = new Set(['md', 'mdx', 'mdoc', 'markdown']);

// The file extensions a glob pattern can match. A pattern ends in its
// extension, either alone ("*.mdoc") or as a brace group ("**/*.{md,mdx}").
const extensionsOf = (pattern: unknown): readonly string[] =>
  (Array.isArray(pattern) ? pattern : [pattern || '']).flatMap((glob: unknown) => {
    const extensions = String(glob).match(/\.(\{[^}]*\}|[A-Za-z0-9]+)$/)?.[1];
    if (extensions === undefined) {
      return [];
    }
    return extensions
      .replace(/[{}]/g, '')
      .split(',')
      .map((extension) => extension.trim().toLowerCase())
      .filter(Boolean);
  });

/** What is said of a collection's loader: its kind, and what that kind says of itself. */
type LoaderRecord = Readonly<Record<string, unknown>>;

/** One collection of the manifest, as contentConfig.ts reads it back. */
interface CollectionRecord {
  readonly name: string;
  readonly editable: boolean;
  readonly loader?: LoaderRecord;
  readonly extensions?: readonly string[];
  readonly hasBody?: boolean;
  readonly idFromFile?: boolean;
  readonly schema?: unknown;
  readonly freeform?: boolean;
  readonly crossFieldChecks?: boolean;
  readonly error?: string;
}

const messageOf = (error: unknown): string => String((isObject(error) && error['message']) || error);

const imageStub = (): unknown => withMetadata(z.string(), { astroImage: true });

function describeLoader(loader: unknown): LoaderRecord {
  if (!loader) {
    return { kind: 'none' };
  }
  const tagged: unknown = isObject(loader) ? Reflect.get(loader, LOADER) : undefined;
  if (isObject(tagged)) {
    // A wrapper around file() (Webstudio's tableFile()) spreads file()'s tag and
    // adds its own plain `source` descriptor beside it.
    const source = typeof loader === 'object' ? plainDescriptor(ownValue(loader, 'source')) : undefined;
    return source === undefined ? tagged : { ...tagged, source };
  }
  // Somebody's own loader: an object with load(), or the result of calling a
  // factory. Its entries come from wherever it says, and are rebuilt on every
  // sync, so nothing the editor writes to them would survive.
  return {
    kind: 'custom',
    name: isObject(loader) && typeof loader !== 'function' && typeof loader['name'] === 'string' ? loader['name'] : undefined,
    // A loader Webstudio wrote says what it fetches in a plain `source`
    // descriptor; the app checks it against the loader's name and the marker
    // in its file before believing it (loaderRecognition.ts).
    source: typeof loader === 'object' ? plainDescriptor(ownValue(loader, 'source')) : undefined,
  };
}

// A property's own data value, without running a getter.
function ownValue(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

function describeCollection(name: string, collection: unknown): CollectionRecord {
  if (!collection || typeof collection !== 'object' || !isObject(collection)) {
    return { name, editable: false, error: 'Not a collection definition.' };
  }

  const loader = describeLoader(collection['loader']);
  const extensions = loader['kind'] === 'glob' ? extensionsOf(loader['pattern']) : [];
  const record = {
    name,
    editable: loader['kind'] === 'glob' || loader['kind'] === 'file',
    loader,
    extensions,
    hasBody: extensions.some((extension) => BODY_EXT.has(extension)),
    // An id that comes from a field or a filename convention rather than the
    // file path — editing the wrong thing renames the entry.
    idFromFile: loader['kind'] === 'glob' && !loader['generateId'],
  };

  const raw = rawSchemaOf(collection);
  if (raw === undefined) {
    // No schema: every key in the file is allowed, and none is required.
    return { ...record, freeform: true };
  }

  let crossFieldChecks: boolean | undefined;
  try {
    const schema = builtSchema(raw);
    crossFieldChecks = hasCrossFieldChecks(schema);
    return { ...record, crossFieldChecks, schema: toJsonSchema(schema) };
  } catch (error: unknown) {
    const unread = { ...record, error: `Couldn't read the schema — ${messageOf(error)}` };
    return crossFieldChecks === undefined ? unread : { ...unread, crossFieldChecks };
  }
}

// A loader may carry the schema instead of the collection.
function rawSchemaOf(collection: Readonly<Record<string, unknown>>): unknown {
  const loader = collection['loader'];
  return collection['schema'] ?? (isObject(loader) ? loader['schema'] : undefined) ?? undefined;
}

// `schema: ({ image }) => …` is the only form that can use image().
function builtSchema(raw: unknown): unknown {
  return typeof raw === 'function' ? Reflect.apply(raw, undefined, [{ image: imageStub }]) : raw;
}

/** The project's config module's `collections`, when it exports them. */
function collectionsOf(config: unknown): Record<string, unknown> | undefined {
  const collections = isObject(config) ? config['collections'] : undefined;
  return typeof collections === 'object' && isObject(collections) ? collections : undefined;
}

export function describe(config: unknown): { readonly error?: string; readonly collections: readonly CollectionRecord[] } {
  const collections = collectionsOf(config);
  if (collections === undefined) {
    return { error: 'The content config has no `collections` export.', collections: [] };
  }
  return {
    collections: Object.entries(collections).map(([name, collection]) => describeCollection(name, collection)),
  };
}

// --- validation ------------------------------------------------------------
//
// The same schemas, used the way Astro uses them. A form can enforce a field's
// own rules on its own, but not `.refine()` or `.superRefine()` — those see the
// whole entry, and the only thing that can answer them is the schema itself.
// So an edited entry is parsed here, against the real zod, and what comes back
// is the list of issues with the exact paths they belong to.

const schemaCache = new Map<string, unknown>();

function schemaOf(config: unknown, name: string): unknown {
  if (schemaCache.has(name)) {
    return schemaCache.get(name);
  }
  const collection = collectionsOf(config)?.[name];
  const schema = (isObject(collection) && builtSchema(rawSchemaOf(collection))) || undefined;
  schemaCache.set(name, schema);
  return schema;
}

interface ValidationIssue {
  readonly path: readonly unknown[];
  readonly message: unknown;
  readonly code: unknown;
}

export function validate(
  config: unknown,
  request: { readonly collection: string; readonly data: unknown },
): { readonly issues: readonly ValidationIssue[]; readonly unchecked?: true } {
  const schema = schemaOf(config, request.collection);
  // No schema means every shape is allowed — which is a real answer, not a
  // missing one.
  if (!schema) {
    return { issues: [], unchecked: true };
  }
  const parse = isObject(schema) ? schema['safeParse'] : undefined;
  if (typeof parse !== 'function') {
    throw new Error('The collection has a schema that cannot check an entry.');
  }
  const result: unknown = Reflect.apply(parse, schema, [request.data]);
  if (isObject(result) && result['success']) {
    return { issues: [] };
  }
  const error = isObject(result) ? result['error'] : undefined;
  const issues = isObject(error) ? error['issues'] : undefined;
  if (!Array.isArray(issues)) {
    throw new Error('The collection schema refused the entry without saying why.');
  }
  return { issues: issues.filter(isObject).map(issueOf) };
}

function issueOf(issue: Readonly<Record<string, unknown>>): ValidationIssue {
  const segments: readonly unknown[] = Array.isArray(issue['path']) ? issue['path'] : [];
  return {
    path: segments.map((segment) => (typeof segment === 'symbol' ? String(segment) : segment)),
    message: issue['message'],
    code: issue['code'],
  };
}

// --- the build's rows -------------------------------------------------------
//
// A file() loader's parser, run once over the file's text, the way Astro runs
// it at sync: the app learns whether it throws (the build then has no rows)
// and which rows it makes (electron/content/sources/buildCheck.ts). The parser
// is part of the config this process already ran; a loader's load() never is.

// An answer is one line the app reads whole. A parser's rows go whole, however many; only an answer too large to be
// one string (JSON.stringify throws) says "too large", and the app keeps its own reading of the file.

export async function parseFile(config: unknown, request: { readonly collection: string; readonly text: unknown }): Promise<unknown> {
  const collection = collectionsOf(config)?.[request.collection];
  const loader = isObject(collection) ? collection['loader'] : undefined;
  const parser: unknown = typeof loader === 'object' && loader !== null ? Reflect.get(loader, PARSER) : undefined;
  if (typeof parser !== 'function') {
    return { error: 'no parser' };
  }
  let data: unknown;
  try {
    data = await Reflect.apply(parser, undefined, [String(request.text)]);
  } catch (error: unknown) {
    return { threw: messageOf(error).slice(0, 300) };
  }
  if (Array.isArray(data)) {
    return serialized({ shape: 'array', data });
  }
  if (data && typeof data === 'object') {
    return serialized({ shape: 'keyed', data });
  }
  return { shape: 'other' };
}

function serialized(answer: unknown): unknown {
  try {
    const plain: unknown = JSON.parse(JSON.stringify(answer));
    return plain;
  } catch {
    return { tooLarge: true };
  }
}
