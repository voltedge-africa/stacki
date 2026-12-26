// Goal: a value that crosses the WebSocket arrives as the value that was sent: `undefined` wherever the contract
// puts it (alone, in an array, as a property that exists), bytes of every kind, an error with its message, and the
// numbers and collections JSON cannot spell; a frame this codec did not write is refused; and size is no limit.
// Methodology: round trips through both frame kinds (text and binary), compared with strict deep equality, which
// tells `undefined` from a missing key and one typed array from another; hostile frames by hand; and payloads of
// tens of megabytes and a million nodes.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'vite-plus/test';
import { toArray, toRecord } from '#dist/shared/core/record.js';
import { decodeWire, encodeWire, encodeWireText } from '#dist/shared/ipc/wireCodec.js';

// A decoded value is unknown: each helper narrows it, and fails the test when it is not what was sent.
function bytesOf(value: unknown): Uint8Array {
  assert.ok(value instanceof Uint8Array, 'bytes arrive as a Uint8Array');
  return value;
}

function recordOf(value: unknown): Record<string, unknown> {
  const fields = toRecord(value);
  assert.ok(fields !== undefined, 'a record arrives as a record');
  return fields;
}

function listOf(value: unknown): unknown[] {
  const items = toArray(value);
  assert.ok(items !== undefined, 'a list arrives as a list');
  return items;
}

function errorOf(value: unknown): Error {
  assert.ok(value instanceof Error, 'an error arrives as an error');
  return value;
}

function binaryFrameOf(value: unknown): Uint8Array {
  const frame = encodeWire(value);
  assert.ok(frame instanceof Uint8Array, 'a value with bytes is a binary frame');
  return frame;
}

/** `value` through the frame `encodeWire` chooses, and through a text frame. Both must agree. */
function roundTrip(value: unknown): unknown {
  const viaChosen = decodeWire(encodeWire(value));
  const viaText = decodeWire(encodeWireText(value));
  assert.deepStrictEqual(viaText, viaChosen, 'the text frame and the chosen frame decode to the same value');
  return viaChosen;
}

test('plain JSON values arrive unchanged, in a text frame', () => {
  // eslint-disable-next-line webstudio/no-null -- JSON null is data a content entry may hold, and must stay null.
  const value = { text: 'héllo ⁣ 😀', count: 3, on: true, off: false, nothing: null, list: [1, 'two', [3]], nested: { deep: { deeper: [] } } };
  assert.equal(typeof encodeWire(value), 'string');
  assert.deepStrictEqual(roundTrip(value), value);
  for (const scalar of ['', 'text', 0, 1.5, -7, true, false]) {
    assert.deepStrictEqual(roundTrip(scalar), scalar);
  }
  // eslint-disable-next-line webstudio/no-null -- as above.
  assert.equal(roundTrip(null), null);
});

test('undefined survives alone, in arrays, and as a property that exists', () => {
  assert.equal(roundTrip(undefined), undefined);
  assert.deepStrictEqual(roundTrip([undefined, 1, undefined]), [undefined, 1, undefined]);
  const record = roundTrip({ present: undefined, other: 1, list: [undefined] });
  assert.deepStrictEqual(record, { present: undefined, other: 1, list: [undefined] });
  assert.ok(Object.hasOwn(recordOf(record), 'present'), 'a property holding undefined still exists');
  // eslint-disable-next-line webstudio/no-null -- the contract tells null from undefined: neither may become the other.
  assert.deepStrictEqual(roundTrip([null, undefined]), [null, undefined]);
  const deep = roundTrip({ a: { b: [{ c: undefined }] } });
  assert.deepStrictEqual(deep, { a: { b: [{ c: undefined }] } });
});

test("an array's holes arrive as undefined", () => {
  const sparse: unknown[] = [];
  sparse[2] = 'last';
  assert.deepStrictEqual(roundTrip(sparse), [undefined, undefined, 'last']);
});

test('numbers JSON cannot spell, bigint, dates, maps and sets survive', () => {
  assert.ok(Number.isNaN(roundTrip(Number.NaN)));
  assert.equal(roundTrip(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
  assert.equal(roundTrip(Number.NEGATIVE_INFINITY), Number.NEGATIVE_INFINITY);
  assert.ok(Object.is(roundTrip(-0), -0));
  assert.equal(roundTrip(12345678901234567890n), 12345678901234567890n);
  assert.deepStrictEqual(roundTrip(new Date(1_700_000_000_123)), new Date(1_700_000_000_123));
  const invalid = roundTrip(new Date(Number.NaN));
  assert.ok(invalid instanceof Date && Number.isNaN(invalid.getTime()));
  assert.deepStrictEqual(
    roundTrip(
      new Map<unknown, unknown>([
        ['key', { inner: undefined }],
        [2, new Set([1, 'two', undefined])],
      ]),
    ),
    new Map<unknown, unknown>([
      ['key', { inner: undefined }],
      [2, new Set([1, 'two', undefined])],
    ]),
  );
  assert.deepStrictEqual(roundTrip(new Set([new Map([[1, [undefined]]])])), new Set([new Map([[1, [undefined]]])]));
});

test('bytes of every kind survive, and choose a binary frame', () => {
  const bytes = Uint8Array.from([0, 1, 2, 253, 254, 255]);
  binaryFrameOf({ bytes });
  const decoded = recordOf(roundTrip({ bytes, mime: 'image/png' }));
  assert.deepStrictEqual([...bytesOf(decoded['bytes'])], [...bytes]);
  assert.equal(decoded['mime'], 'image/png');

  // Node's Buffer arrives as a Uint8Array with the same bytes, as it did through Electron's IPC.
  const fromBuffer = bytesOf(roundTrip(Buffer.from('héllo', 'utf8')));
  assert.equal(Buffer.from(fromBuffer).toString('utf8'), 'héllo');

  const buffer = Uint8Array.from([9, 8, 7]).buffer;
  const decodedBuffer = roundTrip(buffer);
  assert.ok(decodedBuffer instanceof ArrayBuffer);
  assert.deepStrictEqual([...new Uint8Array(decodedBuffer)], [9, 8, 7]);

  assert.deepStrictEqual(roundTrip(new Float64Array([1.5, -2.25, Number.NaN])), new Float64Array([1.5, -2.25, Number.NaN]));
  assert.deepStrictEqual(roundTrip(new Uint16Array([1, 65535])), new Uint16Array([1, 65535]));
  assert.deepStrictEqual(roundTrip(new BigInt64Array([-5n, 5n])), new BigInt64Array([-5n, 5n]));
  assert.deepStrictEqual(roundTrip(new Uint8ClampedArray([0, 255])), new Uint8ClampedArray([0, 255]));
  const view = roundTrip(new DataView(Uint8Array.from([1, 2, 3, 4]).buffer));
  assert.ok(view instanceof DataView);
  assert.equal(view.getUint32(0), 0x01020304);
});

test('a view over part of a buffer carries only its own bytes, and empty bytes stay empty', () => {
  const whole = Uint8Array.from([10, 11, 12, 13, 14, 15]);
  const part = whole.subarray(2, 5);
  assert.deepStrictEqual([...bytesOf(roundTrip(part))], [12, 13, 14]);
  assert.equal(bytesOf(roundTrip(new Uint8Array(0))).byteLength, 0);
  const empty = roundTrip(new ArrayBuffer(0));
  assert.ok(empty instanceof ArrayBuffer && empty.byteLength === 0);
  // Several runs in one frame, each found again by its own offset.
  const several = listOf(roundTrip([Uint8Array.from([1]), 'between', Uint8Array.from([2, 3]), new Uint8Array(0), Uint8Array.from([4, 5, 6])]));
  assert.deepStrictEqual(
    several.map((item) => (item instanceof Uint8Array ? [...item] : item)),
    [[1], 'between', [2, 3], [], [4, 5, 6]],
  );
});

test('base64 is right at every length around a group boundary', () => {
  for (let length = 0; length <= 10; length += 1) {
    const bytes = Uint8Array.from({ length }, (_unused, index) => (index * 37 + 201) % 256);
    const text = encodeWireText(bytes);
    assert.ok(text.includes(Buffer.from(bytes).toString('base64')), `length ${length} is standard base64`);
    assert.deepStrictEqual([...bytesOf(decodeWire(text))], [...bytes]);
  }
});

test('an error keeps its name, its message and its stack', () => {
  const error = new TypeError('Refusing to touch a file outside the open project.⁣{"key":"error.outside"}');
  const decoded = errorOf(roundTrip(error));
  assert.equal(decoded.message, error.message);
  assert.equal(decoded.name, 'TypeError');
  assert.equal(decoded.stack, error.stack);
  const inside = recordOf(roundTrip({ ok: false, error: new Error('inner') }));
  assert.equal(errorOf(inside['error']).message, 'inner');
  assert.equal(errorOf(roundTrip(new Error(''))).message, '');
});

test("a record of the person's own that holds the tag's name, or __proto__, arrives as theirs", () => {
  const tagged = { $w: 'u', other: { $w: { $w: 'b' } }, list: [{ $w: 1 }] };
  assert.deepStrictEqual(roundTrip(tagged), tagged);
  const hostile: unknown = JSON.parse('{"__proto__": {"polluted": true}, "safe": 1}');
  const decoded = recordOf(roundTrip(hostile));
  assert.ok(Object.hasOwn(decoded, '__proto__'), '__proto__ stays an own property');
  assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
  assert.equal(Reflect.get({}, 'polluted'), undefined, 'no prototype was touched');
});

test('an instance of a class arrives as the record of its own properties', () => {
  class Point {
    readonly x = 1;
    readonly y = undefined;
    describe(): string {
      return 'a point';
    }
  }
  assert.deepStrictEqual(roundTrip(new Point()), { x: 1, y: undefined });
});

test('what cannot cross is refused where it is encoded', () => {
  assert.throws(() => encodeWire(() => undefined), /function cannot cross/);
  assert.throws(() => encodeWire({ deep: [Symbol('s')] }), /symbol cannot cross/);
  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  assert.throws(() => encodeWire(cyclic), /contains itself/);
  const loop: unknown[] = [];
  loop.push([loop]);
  assert.throws(() => encodeWire(loop), /contains itself/);
});

test('a value reached twice is not a cycle: it arrives as two copies', () => {
  const shared = { value: 1 };
  assert.deepStrictEqual(roundTrip({ first: shared, second: shared, list: [shared, shared] }), {
    first: { value: 1 },
    second: { value: 1 },
    list: [{ value: 1 }, { value: 1 }],
  });
});

test('a frame this codec did not write is refused', () => {
  assert.throws(() => decodeWire('not json'));
  assert.throws(() => decodeWire('{"$w":"zz"}'), /unknown tag/);
  assert.throws(() => decodeWire('{"$w":"n","v":"7"}'), /unknown number/);
  assert.throws(() => decodeWire('{"$w":"b","t":"Uint8Array","at":0,"n":4}'), /names bytes it does not carry/);
  assert.throws(() => decodeWire('{"$w":"b","t":"Nope","v":""}'), /unknown kind of bytes/);
  assert.throws(() => decodeWire('{"$w":"b","t":"Uint8Array","v":"abc"}'), /whole groups/);
  assert.throws(() => decodeWire('{"$w":"b","t":"Uint8Array","v":"ab!="}'), /outside its alphabet/);
  assert.throws(() => decodeWire('{"$w":"m","v":[[1]]}'), /a key and a value/);
  assert.throws(() => decodeWire('{"$w":"o","v":[]}'), /holds no record/);
  assert.throws(() => decodeWire('{"$w":"e","name":"Error"}'), /message is not text/);
  assert.throws(() => decodeWire(new Uint8Array([1, 0, 0])), /shorter than its prefix/);
  assert.throws(() => decodeWire(new Uint8Array([9, 0, 0, 0, 0])), /unknown binary frame version/);
  assert.throws(() => decodeWire(new Uint8Array([1, 0, 0, 0, 200, 123])), /shorter than its header/);
  // A run of bytes that reaches past the end of its frame.
  const frame = binaryFrameOf(Uint8Array.from([1, 2, 3]));
  assert.throws(() => decodeWire(frame.subarray(0, frame.byteLength - 1)), /outside its frame/);
});

test('a binary frame decodes from an ArrayBuffer and from a view into a larger buffer', () => {
  const frame = binaryFrameOf({ bytes: Uint8Array.from([5, 6, 7]), note: undefined });
  const padded = new Uint8Array(frame.byteLength + 16);
  padded.set(frame, 8);
  const expected = { bytes: Uint8Array.from([5, 6, 7]), note: undefined };
  assert.deepStrictEqual(decodeWire(padded.subarray(8, 8 + frame.byteLength)), expected);
  assert.deepStrictEqual(decodeWire(frame.slice().buffer), expected);
});

test('decoded bytes own their memory: changing the frame afterwards does not change them', () => {
  const frame = binaryFrameOf(Uint8Array.from([1, 2, 3]));
  const decoded = bytesOf(decodeWire(frame));
  frame.fill(0);
  assert.deepStrictEqual([...decoded], [1, 2, 3]);
});

test('no size limit: 48 MiB of bytes cross in one binary frame, untouched', () => {
  const bytes = new Uint8Array(48 * 1024 * 1024);
  // Random at both ends and at a group boundary in the middle; the rest is a pattern cheap to check.
  bytes.set(randomBytes(4096), 0);
  bytes.set(randomBytes(4096), bytes.byteLength - 4096);
  for (let at = 4096; at < bytes.byteLength - 4096; at += 4099) {
    bytes[at] = at % 251;
  }
  const frame = binaryFrameOf({ name: 'large.bin', bytes });
  assert.ok(frame.byteLength < bytes.byteLength + 1024, 'bytes are not inflated in a binary frame');
  const decoded = bytesOf(recordOf(decodeWire(frame))['bytes']);
  assert.equal(decoded.byteLength, bytes.byteLength);
  assert.equal(Buffer.compare(decoded, bytes), 0);
});

test('no size limit: 12 MiB of bytes cross a text frame as base64', () => {
  const bytes = new Uint8Array(randomBytes(12 * 1024 * 1024 + 1));
  const decoded = bytesOf(decodeWire(encodeWireText(bytes)));
  assert.equal(Buffer.compare(decoded, bytes), 0);
});

test('no size limit: a million nodes and a 40 MB string cross a text frame', () => {
  const rows = Array.from({ length: 250_000 }, (_unused, index) => ({ id: index, label: index % 3 === 0 ? undefined : `row ${index}`, tags: [index] }));
  const decodedRows = listOf(decodeWire(encodeWire(rows)));
  assert.equal(decodedRows.length, rows.length);
  assert.deepStrictEqual(decodedRows[0], { id: 0, label: undefined, tags: [0] });
  assert.deepStrictEqual(decodedRows[249_999], { id: 249_999, label: undefined, tags: [249_999] });
  assert.deepStrictEqual(decodedRows[100_001], rows[100_001]);
  const long = 'page source ✓ '.repeat(3_000_000);
  const source = recordOf(decodeWire(encodeWire({ source: long })))['source'];
  assert.ok(typeof source === 'string' && source.length === long.length && source.endsWith('page source ✓ '));
});

test('depth costs memory, never the call stack of the walk: 2,000 levels cross', () => {
  let nested: unknown = { leaf: undefined };
  for (let level = 0; level < 2_000; level += 1) {
    nested = level % 2 === 0 ? [nested] : { child: nested };
  }
  let decoded = decodeWire(encodeWire(nested));
  for (let level = 1_999; level >= 0; level -= 1) {
    decoded = level % 2 === 0 ? listOf(decoded)[0] : recordOf(decoded)['child'];
  }
  assert.deepStrictEqual(decoded, { leaf: undefined });
});

test('a text rewrite sees every text value once, in both directions, and nothing that is not one', () => {
  const seen: string[] = [];
  const outward = (text: string): string => {
    seen.push(text);
    return text === 'http://127.0.0.1:4321' ? 'http://127.0.0.1:49700' : text;
  };
  const inward = (text: string): string => (text === 'http://127.0.0.1:49700' ? 'http://127.0.0.1:4321' : text);
  const value = {
    url: 'http://127.0.0.1:4321',
    nested: [{ 'http://127.0.0.1:4321': 'key stays', when: new Date(5), fault: new Error('http://127.0.0.1:4321') }, 'plain'],
    bytes: Uint8Array.from([1, 2]),
    count: 3,
    missing: undefined,
  };
  const frame = encodeWire(value, outward);
  // Keys, an error's message, a date and bytes are not text values: only the three strings were offered.
  assert.deepStrictEqual(seen, ['http://127.0.0.1:4321', 'key stays', 'plain']);
  const sent = decodeWire(frame);
  assert.equal(recordOf(sent)['url'], 'http://127.0.0.1:49700');
  const first = recordOf(listOf(recordOf(sent)['nested'])[0]);
  assert.equal(first['http://127.0.0.1:4321'], 'key stays');
  assert.equal(errorOf(first['fault']).message, 'http://127.0.0.1:4321');
  // Back through the other rewrite, the address is the one that was sent, and nothing else moved.
  const back = recordOf(decodeWire(frame, inward));
  assert.equal(back['url'], 'http://127.0.0.1:4321');
  assert.deepStrictEqual(back['bytes'], value.bytes);
  assert.deepStrictEqual(listOf(back['nested'])[1], 'plain');
  // A root that is text is rewritten like any other.
  assert.equal(decodeWire(encodeWire('http://127.0.0.1:4321', outward)), 'http://127.0.0.1:49700');
  assert.equal(decodeWire(encodeWire('http://127.0.0.1:49700'), inward), 'http://127.0.0.1:4321');
});
