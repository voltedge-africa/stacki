// Goal: each side of the WebSocket accepts exactly the messages the other side sends, after the codec: a page's
// calls and its few one-way sends, the server's results (with a thrown error still an error), events and preview
// routes. Anything else is refused before a handler or a subscriber sees it.
// Methodology: every message kind through the codec and its parser, and each malformed shape through the parser.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { decodeWire, encodeWire } from '#dist/shared/ipc/wireCodec.js';
import { BOOT_SEND_CHANNELS, parseClientMessage, parseServerMessage, type ClientMessage, type ServerMessage } from '#dist/shared/ipc/wireProtocol.js';

const fromPage = (message: ClientMessage): ClientMessage => parseClientMessage(decodeWire(encodeWire(message)));
const fromServer = (message: ServerMessage): ServerMessage => parseServerMessage(decodeWire(encodeWire(message)));

test("a page's call and its one-way sends arrive as sent", () => {
  const invoke: ClientMessage = { kind: 'invoke', id: 7, channel: 'page:read', payload: '/site/src/pages/index.astro' };
  assert.deepStrictEqual(fromPage(invoke), invoke);
  const noPayload: ClientMessage = { kind: 'invoke', id: 0, channel: 'settings:get', payload: undefined };
  assert.deepStrictEqual(fromPage(noPayload), noPayload);
  const bytes: ClientMessage = { kind: 'invoke', id: 8, channel: 'terminal:clipboardImage', payload: { bytes: Uint8Array.from([1, 2, 3]), mime: 'image/png' } };
  assert.deepStrictEqual(fromPage(bytes), bytes);
  const keystroke: ClientMessage = { kind: 'send', channel: 'terminal:input', payload: { id: 't1', data: 'a' } };
  assert.deepStrictEqual(fromPage(keystroke), keystroke);
  for (const channel of BOOT_SEND_CHANNELS) {
    assert.deepStrictEqual(fromPage({ kind: 'send', channel, payload: undefined }), { kind: 'send', channel, payload: undefined });
  }
});

test('a page may send only on the one-way channels, and a call needs a whole-number id and a channel', () => {
  assert.throws(() => parseClientMessage({ kind: 'send', channel: 'page:edit', payload: {} }), /may not send on that channel/);
  assert.throws(() => parseClientMessage({ kind: 'send', channel: 'assets:changed', payload: {} }), /may not send on that channel/);
  assert.throws(() => parseClientMessage({ kind: 'invoke', id: -1, channel: 'page:read', payload: 'x' }), /whole number/);
  assert.throws(() => parseClientMessage({ kind: 'invoke', id: 1.5, channel: 'page:read', payload: 'x' }), /whole number/);
  assert.throws(() => parseClientMessage({ kind: 'invoke', id: 1, channel: '', payload: 'x' }), /short name/);
  assert.throws(() => parseClientMessage({ kind: 'invoke', id: 1, channel: 7, payload: 'x' }), /short name/);
  assert.throws(() => parseClientMessage({ kind: 'event', channel: 'fs:changed', payload: {} }), /unknown message from the page/);
  assert.throws(() => parseClientMessage('invoke'));
  assert.throws(() => parseClientMessage(undefined));
});

test("the server's results, events and preview routes arrive as sent", () => {
  const value: ServerMessage = { kind: 'result', id: 7, ok: true, value: { ok: true, text: 'page', missing: undefined } };
  assert.deepStrictEqual(fromServer(value), value);
  const nothing: ServerMessage = { kind: 'result', id: 9, ok: true, value: undefined };
  assert.deepStrictEqual(fromServer(nothing), nothing);
  const event: ServerMessage = { kind: 'event', channel: 'fs:changed', payload: { files: ['/site/src/pages/index.astro'] } };
  assert.deepStrictEqual(fromServer(event), event);
  const previews: ServerMessage = { kind: 'previews', routes: [{ upstream: 'http://127.0.0.1:4321', proxy: 'http://127.0.0.1:49700' }] };
  assert.deepStrictEqual(fromServer(previews), previews);
  assert.deepStrictEqual(fromServer({ kind: 'previews', routes: [] }), { kind: 'previews', routes: [] });
});

test('a thrown error arrives as an error with its message; what was thrown and is not one still fails the call', () => {
  const failed = fromServer({ kind: 'result', id: 3, ok: false, error: new Error('Refusing to touch a file outside the open project.') });
  assert.ok(failed.kind === 'result' && !failed.ok);
  assert.ok(failed.error instanceof Error);
  assert.equal(failed.error.message, 'Refusing to touch a file outside the open project.');
  const odd = parseServerMessage({ kind: 'result', id: 4, ok: false, error: 'plain text' });
  assert.ok(odd.kind === 'result' && !odd.ok);
  assert.equal(odd.error.message, 'plain text');
});

test("a message that is not the server's is refused", () => {
  assert.throws(() => parseServerMessage({ kind: 'invoke', id: 1, channel: 'page:read', payload: 'x' }), /unknown message from the server/);
  assert.throws(() => parseServerMessage({ kind: 'result', ok: true, value: 1 }), /whole number/);
  assert.throws(() => parseServerMessage({ kind: 'event', payload: 1 }), /short name/);
  assert.throws(() => parseServerMessage({ kind: 'previews', routes: 'none' }), /are a list/);
  // A route is a plain http origin: nothing with a path, credentials or another scheme can be framed through it.
  for (const proxy of [
    'http://127.0.0.1:49700/',
    'http://127.0.0.1:49700/x',
    'https://127.0.0.1:49700',
    'http://user@127.0.0.1:49700',
    'javascript:alert(1)',
    7,
  ]) {
    assert.throws(() => parseServerMessage({ kind: 'previews', routes: [{ upstream: 'http://127.0.0.1:4321', proxy }] }), `refuses ${String(proxy)}`);
  }
});
