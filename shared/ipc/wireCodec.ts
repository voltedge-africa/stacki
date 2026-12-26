// The wire codec: one value to one WebSocket frame and back, for the calls, sends and events the page and the
// server exchange (docs/plans/thin-client.md). Electron's IPC copied values by structured clone; a WebSocket carries
// text or bytes, and plain JSON loses exactly what the contract relies on:
//
//   - `undefined`, which is how the contract says absence (never `null`), as a value, in an array, and as a
//     property that exists and holds it;
//   - bytes (`Uint8Array`, Node's `Buffer`, `ArrayBuffer`, the other typed arrays), which a clipboard image and a
//     font preview carry;
//   - an `Error`, whose message carries a refusal's sentence and its reference (shared/core/i18n/referencedMessage.ts);
//   - the numbers JSON has no spelling for (`NaN`, the infinities, `-0`), `bigint`, `Date`, `Map` and `Set`.
//
// So a value becomes a JSON tree in which each of those is a small tagged object, and the tree becomes one frame:
//
//   text frame    the JSON, with bytes as base64. What a value without bytes always is.
//   binary frame  one version byte, the JSON's length (four bytes, big-endian), the JSON, then every run of bytes end
//                 to end; the JSON names each run by its offset and length. Bytes are never inflated to text.
//
// There is no size limit here (AGENTS.md rule 11): a frame is as large as its value, up to what the JavaScript
// engine can hold in one string or one buffer. The value's own depth bounds the walk, which keeps its own stack
// instead of recursing, so a deep page tree costs memory, never the call stack. (The engine's JSON functions still
// recurse natively; they are the platform's bound.)
//
// What does not cross, and throws when asked to: a function, a symbol, and a value that contains itself. A value
// reached twice arrives as two copies, and an array's holes arrive as `undefined`.

import { toRecord } from '../core/record';

/** One frame: text, or bytes for a value that carries bytes. */
export type WireFrame = string | Uint8Array;

// The property that marks a tagged object. A record of the person's own that happens to hold it is wrapped (`o`),
// so no user content can be mistaken for a tag.
const TAG = '$w';

const BINARY_VERSION = 1;
const BINARY_PREFIX_BYTES = 5;
// The JSON of a binary frame is addressed by a four-byte length. No engine holds a string whose UTF-8 is longer.
const HEADER_BYTES_MAX = 0xffff_ffff;

// eslint-disable-next-line webstudio/no-null -- JSON null is a value on the wire: a content entry's `null` must arrive as `null`.
type Json = null | boolean | number | string | Json[] | JsonRecord;
interface JsonRecord {
  [key: string]: Json;
}

const VIEW_KINDS = [
  'Uint8Array',
  'Uint8ClampedArray',
  'Int8Array',
  'Uint16Array',
  'Int16Array',
  'Uint32Array',
  'Int32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'DataView',
] as const;
type ViewKind = (typeof VIEW_KINDS)[number];
type BytesKind = ViewKind | 'ArrayBuffer';

/**
 * A rewrite of every text value as it crosses, in the same walk that encodes or decodes it: the server's preview
 * proxy swaps a site's address for the address a page can frame it from (electron/http/addressTranslation.ts), and a
 * second walk over a large page would cost as much as the first. Keys, error messages and bytes are never passed to it.
 */
export type WireTextRewrite = (text: string) => string;

/** Encodes `value` as one frame: text when it carries no bytes, binary when it does. */
export function encodeWire(value: unknown, rewrite?: WireTextRewrite): WireFrame {
  const blobs: Uint8Array[] = [];
  const tree = toTree(value, blobs, rewrite);
  if (blobs.length === 0) {
    return JSON.stringify(tree);
  }
  return binaryFrame(JSON.stringify(tree), blobs);
}

/** Encodes `value` as text whatever it carries, with bytes as base64: for a transport that has no binary frames. */
export function encodeWireText(value: unknown): string {
  return JSON.stringify(toTree(value, undefined, undefined));
}

/** Decodes a frame. Throws on a frame this codec did not write: a frame is untrusted until it is decoded. */
export function decodeWire(frame: string | Uint8Array | ArrayBuffer, rewrite?: WireTextRewrite): unknown {
  if (typeof frame === 'string') {
    return fromTree(parseJson(frame), { blobs: undefined, rewrite });
  }
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.byteLength < BINARY_PREFIX_BYTES) {
    throw new Error('wire: a binary frame is shorter than its prefix');
  }
  if (bytes[0] !== BINARY_VERSION) {
    throw new Error(`wire: unknown binary frame version ${String(bytes[0])}`);
  }
  const headerBytes = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, false);
  const blobsAt = BINARY_PREFIX_BYTES + headerBytes;
  if (blobsAt > bytes.byteLength) {
    throw new Error('wire: a binary frame is shorter than its header says');
  }
  const header = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(BINARY_PREFIX_BYTES, blobsAt));
  return fromTree(parseJson(header), { blobs: bytes.subarray(blobsAt), rewrite });
}

function parseJson(text: string): unknown {
  // JSON.parse returns `any`; the tree stays unknown, and every tag is checked as it is opened.
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function binaryFrame(header: string, blobs: readonly Uint8Array[]): Uint8Array {
  const headerBytes = new TextEncoder().encode(header);
  if (headerBytes.byteLength > HEADER_BYTES_MAX) {
    throw new Error('wire: the value is larger than one frame can address');
  }
  let blobBytes = 0;
  for (const blob of blobs) {
    blobBytes += blob.byteLength;
  }
  const frame = new Uint8Array(BINARY_PREFIX_BYTES + headerBytes.byteLength + blobBytes);
  frame[0] = BINARY_VERSION;
  new DataView(frame.buffer).setUint32(1, headerBytes.byteLength, false);
  frame.set(headerBytes, BINARY_PREFIX_BYTES);
  let at = BINARY_PREFIX_BYTES + headerBytes.byteLength;
  for (const blob of blobs) {
    frame.set(blob, at);
    at += blob.byteLength;
  }
  return frame;
}

// ---------------------------------------------------------------------------
// Value to tree
// ---------------------------------------------------------------------------

/** A container being filled: its children are converted one per turn of the loop in `toTree`. */
type EncodeFrame = ListFrame | RecordFrame;

interface ListFrame {
  readonly kind: 'list';
  /** The value this container came from, held while its children are walked so a value inside itself is seen. */
  readonly source: object;
  readonly values: ArrayLike<unknown>;
  readonly target: Json[];
  index: number;
}

interface RecordFrame {
  readonly kind: 'record';
  readonly source: object;
  readonly keys: readonly string[];
  readonly target: JsonRecord;
  index: number;
}

/** One walk's state: the containers still being filled, and the runs of bytes found so far. */
class EncodeState {
  readonly stack: EncodeFrame[] = [];
  /** The containers being walked now, outermost first: a value met again while it is open contains itself. */
  readonly open = new Set<object>();
  private blobBytes = 0;

  /** `blobs` are the runs of bytes of a binary frame, or undefined for a text frame, where bytes become base64. */
  constructor(
    private readonly blobs: Uint8Array[] | undefined,
    readonly rewrite: WireTextRewrite | undefined,
  ) {}

  get binary(): boolean {
    return this.blobs !== undefined;
  }

  /** Keeps a run of bytes for the frame's tail and answers where it starts there. */
  addBlob(bytes: Uint8Array): number {
    const at = this.blobBytes;
    this.blobs?.push(bytes);
    this.blobBytes += bytes.byteLength;
    return at;
  }
}

function toTree(value: unknown, blobs: Uint8Array[] | undefined, rewrite: WireTextRewrite | undefined): Json {
  const state = new EncodeState(blobs, rewrite);
  const root = encodeValue(value, state);
  // Ends when every container opened has had every child converted: the value's own size is the bound.
  for (let frame = state.stack.at(-1); frame !== undefined; frame = state.stack.at(-1)) {
    const index = frame.index;
    frame.index += 1;
    if (frame.kind === 'list') {
      if (index < frame.values.length) {
        frame.target[index] = encodeValue(frame.values[index], state);
        continue;
      }
    } else {
      const key = frame.keys[index];
      if (key !== undefined) {
        setField(frame.target, key, encodeValue(Reflect.get(frame.source, key), state));
        continue;
      }
    }
    state.stack.pop();
    state.open.delete(frame.source);
  }
  return root;
}

/** The tree for `value`. A container comes back empty and is filled by the loop in `toTree`. */
function encodeValue(value: unknown, state: EncodeState): Json {
  switch (typeof value) {
    case 'string':
      return state.rewrite === undefined ? value : state.rewrite(value);
    case 'boolean':
      return value;
    case 'number':
      return encodeNumber(value);
    case 'undefined':
      return { [TAG]: 'u' };
    case 'bigint':
      return { [TAG]: 'i', v: value.toString() };
    case 'object':
      return value === null ? value : encodeObject(value, state);
    case 'function':
    case 'symbol':
      throw new Error(`wire: a ${typeof value} cannot cross the wire`);
    default:
      throw new Error(`wire: unknown kind of value ${typeof value}`);
  }
}

function encodeNumber(value: number): Json {
  if (Number.isNaN(value)) {
    return { [TAG]: 'n', v: 'NaN' };
  }
  if (value === Number.POSITIVE_INFINITY) {
    return { [TAG]: 'n', v: 'Infinity' };
  }
  if (value === Number.NEGATIVE_INFINITY) {
    return { [TAG]: 'n', v: '-Infinity' };
  }
  if (Object.is(value, -0)) {
    return { [TAG]: 'n', v: '-0' };
  }
  return value;
}

function encodeObject(value: object, state: EncodeState): Json {
  const bytes = bytesOf(value);
  if (bytes !== undefined) {
    return encodeBytes(bytes.kind, bytes.bytes, state);
  }
  if (value instanceof Date) {
    const time = value.getTime();
    // An invalid date has no time; it arrives as an invalid date.
    return Number.isNaN(time) ? { [TAG]: 'd' } : { [TAG]: 'd', v: time };
  }
  if (value instanceof Error) {
    return value.stack === undefined
      ? { [TAG]: 'e', name: value.name, message: value.message }
      : { [TAG]: 'e', name: value.name, message: value.message, stack: value.stack };
  }
  if (state.open.has(value)) {
    throw new Error('wire: a value that contains itself cannot cross the wire');
  }
  state.open.add(value);
  if (Array.isArray(value)) {
    const values: readonly unknown[] = value;
    const target: Json[] = Array.from({ length: values.length });
    state.stack.push({ kind: 'list', source: value, values, target, index: 0 });
    return target;
  }
  if (value instanceof Map || value instanceof Set) {
    // A map's entries are fresh two-item arrays, each walked like any other array.
    const values: readonly unknown[] = Array.from(value);
    const target: Json[] = Array.from({ length: values.length });
    state.stack.push({ kind: 'list', source: value, values, target, index: 0 });
    return { [TAG]: value instanceof Map ? 'm' : 's', v: target };
  }
  const keys = Object.keys(value);
  const target: JsonRecord = {};
  state.stack.push({ kind: 'record', source: value, keys, target, index: 0 });
  // The person's own record may hold the tag's name; wrapped, it is still theirs when it arrives.
  return Object.hasOwn(value, TAG) ? { [TAG]: 'o', v: target } : target;
}

function bytesOf(value: object): { readonly kind: BytesKind; readonly bytes: Uint8Array } | undefined {
  if (ArrayBuffer.isView(value)) {
    return { kind: viewKindOf(value), bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength) };
  }
  if (value instanceof ArrayBuffer) {
    return { kind: 'ArrayBuffer', bytes: new Uint8Array(value) };
  }
  return undefined;
}

function viewKindOf(view: ArrayBufferView): ViewKind {
  if (view instanceof DataView) {
    return 'DataView';
  }
  // Node's Buffer is a Uint8Array by another name, and arrives as one, as it did through Electron.
  const named = VIEW_KINDS.find((kind) => kind === Object.prototype.toString.call(view).slice('[object '.length, -1));
  return named ?? 'Uint8Array';
}

function encodeBytes(kind: BytesKind, bytes: Uint8Array, state: EncodeState): Json {
  if (!state.binary) {
    return { [TAG]: 'b', t: kind, v: base64Of(bytes) };
  }
  return { [TAG]: 'b', t: kind, at: state.addBlob(bytes), n: bytes.byteLength };
}

// ---------------------------------------------------------------------------
// Tree to value
// ---------------------------------------------------------------------------

type DecodeTask =
  | { readonly kind: 'visit'; readonly container: unknown[] | Record<string, unknown> }
  | { readonly kind: 'collect'; readonly holder: unknown[] | Record<string, unknown>; readonly key: string | number; readonly as: 'm' | 's' };

/** What a decode walk reads besides the tree: a binary frame's bytes, and the rewrite of each text value. */
interface DecodeSource {
  readonly blobs: Uint8Array | undefined;
  readonly rewrite: WireTextRewrite | undefined;
}

function fromTree(tree: unknown, source: DecodeSource): unknown {
  // The tree is this function's own (JSON.parse just made it), so it is rewritten in place: each tagged object is
  // replaced by the value it stands for. The root sits in a one-item holder so it is replaced like any child.
  const holder: unknown[] = [tree];
  const tasks: DecodeTask[] = [{ kind: 'visit', container: holder }];
  // Ends when every container of the tree has been visited once: the frame's own size is the bound.
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    if (task.kind === 'collect') {
      collect(task);
    } else if (Array.isArray(task.container)) {
      const items = task.container;
      for (let index = 0; index < items.length; index += 1) {
        items[index] = decodeChild(items, index, source, tasks);
      }
    } else {
      const fields = task.container;
      for (const key of Object.keys(fields)) {
        setField(fields, key, decodeChild(fields, key, source, tasks));
      }
    }
  }
  return holder[0];
}

// A key named `__proto__` must stay an own property (JSON.parse made it one, and a record may hold one), never the prototype.
function setField(fields: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(fields, key, { value, writable: true, enumerable: true, configurable: true });
}

function childOf(holder: unknown[] | Record<string, unknown>, key: string | number): unknown {
  const child: unknown = Reflect.get(holder, key);
  return child;
}

/** What `holder[key]` stands for. A container is returned as it is and queued to be visited. */
function decodeChild(holder: unknown[] | Record<string, unknown>, key: string | number, source: DecodeSource, tasks: DecodeTask[]): unknown {
  const child = childOf(holder, key);
  if (typeof child === 'string') {
    return source.rewrite === undefined ? child : source.rewrite(child);
  }
  if (typeof child !== 'object' || child === null) {
    return child;
  }
  if (Array.isArray(child)) {
    const items: unknown[] = child;
    tasks.push({ kind: 'visit', container: items });
    return items;
  }
  const fields = fieldsOf(child);
  if (!Object.hasOwn(fields, TAG)) {
    tasks.push({ kind: 'visit', container: fields });
    return fields;
  }
  const tag = fields[TAG];
  switch (tag) {
    case 'u':
      return undefined;
    case 'n':
      return decodeNumber(fields['v']);
    case 'i':
      return BigInt(textField(fields, 'v'));
    case 'd':
      return new Date(fields['v'] === undefined ? Number.NaN : numberField(fields, 'v'));
    case 'e':
      return decodeError(fields);
    case 'b':
      return decodeBytes(fields, source.blobs);
    case 'o': {
      const inner = fields['v'];
      if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
        throw new Error('wire: a wrapped record holds no record');
      }
      const wrapped = fieldsOf(inner);
      tasks.push({ kind: 'visit', container: wrapped });
      return wrapped;
    }
    case 'm':
    case 's': {
      const inner = fields['v'];
      if (!Array.isArray(inner)) {
        throw new Error('wire: a map or a set holds no entries');
      }
      const entries: unknown[] = inner;
      // Queued under the visit of its entries, so it runs once every entry has been decoded.
      tasks.push({ kind: 'collect', holder, key, as: tag });
      tasks.push({ kind: 'visit', container: entries });
      return entries;
    }
    default:
      throw new Error(`wire: unknown tag ${String(tag)}`);
  }
}

/** A JSON object as a record whose fields are unknown until each is read. */
function fieldsOf(value: object): Record<string, unknown> {
  const fields = toRecord(value);
  if (fields === undefined) {
    throw new Error('wire: a JSON object is not a record');
  }
  return fields;
}

function collect(task: Extract<DecodeTask, { readonly kind: 'collect' }>): void {
  const entries = childOf(task.holder, task.key);
  if (!Array.isArray(entries)) {
    throw new Error('wire: a map or a set lost its entries');
  }
  const items: readonly unknown[] = entries;
  if (task.as === 's') {
    Reflect.set(task.holder, task.key, new Set(items));
    return;
  }
  const map = new Map<unknown, unknown>();
  for (const entry of items) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error('wire: a map entry is not a key and a value');
    }
    const pair: readonly unknown[] = entry;
    map.set(pair[0], pair[1]);
  }
  Reflect.set(task.holder, task.key, map);
}

function decodeNumber(spelled: unknown): number {
  switch (spelled) {
    case 'NaN':
      return Number.NaN;
    case 'Infinity':
      return Number.POSITIVE_INFINITY;
    case '-Infinity':
      return Number.NEGATIVE_INFINITY;
    case '-0':
      return -0;
    default:
      throw new Error(`wire: unknown number ${String(spelled)}`);
  }
}

function decodeError(fields: Readonly<Record<string, unknown>>): Error {
  const error = new Error(textField(fields, 'message'));
  error.name = textField(fields, 'name');
  const stack = fields['stack'];
  if (typeof stack === 'string') {
    error.stack = stack;
  }
  return error;
}

function decodeBytes(fields: Readonly<Record<string, unknown>>, blobs: Uint8Array | undefined): unknown {
  const kind = fields['t'];
  const inline = fields['v'];
  let bytes: Uint8Array;
  if (typeof inline === 'string') {
    bytes = bytesOfBase64(inline);
  } else {
    if (blobs === undefined) {
      throw new Error('wire: a text frame names bytes it does not carry');
    }
    const at = numberField(fields, 'at');
    const length = numberField(fields, 'n');
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(length) || at < 0 || length < 0 || at + length > blobs.byteLength) {
      throw new Error('wire: a run of bytes lies outside its frame');
    }
    // A copy with its own buffer: the frame is not kept alive by a small value, and a typed array is aligned.
    bytes = blobs.slice(at, at + length);
  }
  return viewOf(kind, bytes);
}

function viewOf(kind: unknown, bytes: Uint8Array): unknown {
  const buffer = bytes.buffer;
  switch (kind) {
    case 'ArrayBuffer':
      return buffer;
    case 'Uint8Array':
      return bytes;
    case 'Uint8ClampedArray':
      return new Uint8ClampedArray(buffer);
    case 'Int8Array':
      return new Int8Array(buffer);
    case 'Uint16Array':
      return new Uint16Array(buffer);
    case 'Int16Array':
      return new Int16Array(buffer);
    case 'Uint32Array':
      return new Uint32Array(buffer);
    case 'Int32Array':
      return new Int32Array(buffer);
    case 'Float32Array':
      return new Float32Array(buffer);
    case 'Float64Array':
      return new Float64Array(buffer);
    case 'BigInt64Array':
      return new BigInt64Array(buffer);
    case 'BigUint64Array':
      return new BigUint64Array(buffer);
    case 'DataView':
      return new DataView(buffer);
    default:
      throw new Error(`wire: unknown kind of bytes ${String(kind)}`);
  }
}

function textField(fields: Readonly<Record<string, unknown>>, name: string): string {
  const value = fields[name];
  if (typeof value !== 'string') {
    throw new Error(`wire: a tagged value's ${name} is not text`);
  }
  return value;
}

function numberField(fields: Readonly<Record<string, unknown>>, name: string): number {
  const value = fields[name];
  if (typeof value !== 'number') {
    throw new Error(`wire: a tagged value's ${name} is not a number`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Base64, for the text frame. Written here because the page has no Buffer and `btoa` takes a string of characters,
// which a large run of bytes cannot be turned into in one call.
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_PAD = 61; // '='
const BASE64_CODES = new Uint8Array(64);
// 255 marks a character outside the alphabet.
const BASE64_VALUES = new Uint8Array(128).fill(255);
for (let index = 0; index < 64; index += 1) {
  const code = BASE64_ALPHABET.charCodeAt(index);
  BASE64_CODES[index] = code;
  BASE64_VALUES[code] = index;
}
// The decoder reads this many characters of text per turn, a multiple of four so every turn holds whole groups.
const BASE64_CHUNK_CHARS = 1 << 16;

function base64Of(bytes: Uint8Array): string {
  const groups = Math.ceil(bytes.byteLength / 3);
  const codes = new Uint8Array(groups * 4);
  let out = 0;
  for (let at = 0; at < bytes.byteLength; at += 3) {
    const first = bytes[at] ?? 0;
    const second = bytes[at + 1] ?? 0;
    const third = bytes[at + 2] ?? 0;
    const left = bytes.byteLength - at;
    codes[out] = BASE64_CODES[first >> 2] ?? 0;
    codes[out + 1] = BASE64_CODES[((first & 0b11) << 4) | (second >> 4)] ?? 0;
    codes[out + 2] = left > 1 ? (BASE64_CODES[((second & 0b1111) << 2) | (third >> 6)] ?? 0) : BASE64_PAD;
    codes[out + 3] = left > 2 ? (BASE64_CODES[third & 0b11_1111] ?? 0) : BASE64_PAD;
    out += 4;
  }
  // The codes are ASCII, so decoding them as UTF-8 gives one character per byte.
  return new TextDecoder().decode(codes);
}

function bytesOfBase64(text: string): Uint8Array {
  if (text.length % 4 !== 0) {
    throw new Error('wire: base64 is not whole groups of four');
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let out = 0;
  for (let from = 0; from < text.length; from += BASE64_CHUNK_CHARS) {
    const end = Math.min(from + BASE64_CHUNK_CHARS, text.length);
    for (let at = from; at < end; at += 4) {
      const last = at + 4 === text.length;
      const first = base64Value(text, at);
      const second = base64Value(text, at + 1);
      const third = last && padding === 2 ? 0 : base64Value(text, at + 2);
      const fourth = last && padding >= 1 ? 0 : base64Value(text, at + 3);
      const group = (first << 18) | (second << 12) | (third << 6) | fourth;
      if (out < bytes.byteLength) {
        bytes[out] = group >> 16;
      }
      if (out + 1 < bytes.byteLength) {
        bytes[out + 1] = (group >> 8) & 0xff;
      }
      if (out + 2 < bytes.byteLength) {
        bytes[out + 2] = group & 0xff;
      }
      out += 3;
    }
  }
  return bytes;
}

function base64Value(text: string, at: number): number {
  const code = text.charCodeAt(at);
  const value = code < 128 ? (BASE64_VALUES[code] ?? 255) : 255;
  if (value === 255) {
    throw new Error('wire: base64 holds a character outside its alphabet');
  }
  return value;
}
