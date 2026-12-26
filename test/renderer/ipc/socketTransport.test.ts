// Goal: in a browser tab `window.avb` works over the page's one WebSocket as it works over Electron's IPC: a call
// gets its own answer or its own error, calls made before the socket opens are sent in order once it does, and a
// pushed event reaches exactly its subscribers. When the socket closes every waiting call fails with a sentence
// that says so and later calls fail at once; the page asks the server at a slowing pace, dials again when it
// answers, and then goes on without a reload, its subscriptions intact; a server that no longer knows the page is
// reported once and never dialled. The application menu's keys, which a tab has no menu for, stop at the page only
// when the page handled them: a key the focused field should have is left to the browser, and so is a key nothing
// listens for.
// Methodology: the transport over stand-in sockets that record what was sent and let the test play the server,
// with frames made by the server's own codec, and a stand-in clock and server answer the test steps by hand; the
// bridge built over it from the real table; the key handling over stand-in listeners. Negative space: an answer
// nobody waits for, an answer on a socket already replaced, a second close, a send after the loss.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { buildBridge } from '#dist/shared/ipc/bridgeTable.js';
import { decodeWire, encodeWire, type WireFrame } from '#dist/shared/ipc/wireCodec.js';
import { parseClientMessage, type ClientMessage, type ServerMessage, type SiteAddresses } from '#dist/shared/ipc/wireProtocol.js';
import type * as MenuKeysModule from '../../../src/ipc/transport/menuKeyBindings.ts';
import type * as NativeEditsModule from '../../../src/ipc/transport/nativeEdits.ts';
import type * as TransportModule from '../../../src/ipc/transport/socketTransport.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const loadRenderer: unknown = loadRendererModule;
const isLoader = (value: unknown): value is (file: string) => unknown => typeof value === 'function';
assert.ok(isLoader(loadRenderer));
const has =
  <T>(name: string) =>
  (value: unknown): value is T =>
    typeof value === 'object' && value !== null && name in value;
const transportModule = loadRenderer('src/ipc/transport/socketTransport.ts');
const editsModule = loadRenderer('src/ipc/transport/nativeEdits.ts');
const keysModule = loadRenderer('src/ipc/transport/menuKeyBindings.ts');
assert.ok(has<typeof TransportModule>('createSocketTransport')(transportModule));
assert.ok(has<typeof NativeEditsModule>('createNativeEdits')(editsModule));
assert.ok(has<typeof MenuKeysModule>('handleMenuKey')(keysModule));
const { createSocketTransport } = transportModule;
// The sentence a call fails with once its socket is gone: what a toast shows.
const CONNECTION_LOST = /^Error: Webstudio lost its connection to this page\./;
const { createNativeEdits } = editsModule;
const { handleMenuKey } = keysModule;

/** A socket the test holds both ends of. */
function standInSocket() {
  const sent: ClientMessage[] = [];
  let listeners: TransportModule.PageSocketListeners | undefined;
  const heard = (): TransportModule.PageSocketListeners => {
    assert.ok(listeners !== undefined, 'the transport listens before anything arrives');
    return listeners;
  };
  const socket: TransportModule.PageSocket = {
    send: (frame: WireFrame) => sent.push(parseClientMessage(decodeWire(frame))),
    listen: (given) => {
      listeners = given;
    },
  };
  return {
    socket,
    sent,
    open: () => heard().opened(),
    close: () => heard().closed(),
    /** A frame as the browser hands it over: text as text, bytes as an ArrayBuffer. */
    answer: (message: ServerMessage) => {
      const frame = encodeWire(message);
      heard().message(typeof frame === 'string' ? frame : new Uint8Array(frame).buffer);
    },
  };
}

type Wire = ReturnType<typeof standInSocket>;

/** The transport with every socket it dialled, a clock the test steps, and the server's answer the test sets. */
function world(local: Readonly<Record<string, (payload: unknown) => unknown>> = {}) {
  const wires: Wire[] = [];
  const seen: {
    refused: number;
    reloads: number;
    restarts: number;
    server: TransportModule.ServerAnswer;
    readonly sites: SiteAddresses[];
    readonly links: string[];
  } = { refused: 0, reloads: 0, restarts: 0, server: 'gone', sites: [], links: [] };
  const waits: { readonly delayMs: number; readonly done: () => void }[] = [];
  const transport = createSocketTransport({
    dial: () => {
      const wire = standInSocket();
      wires.push(wire);
      return wire.socket;
    },
    local,
    server: () => Promise.resolve(seen.server),
    wait: (delayMs) => new Promise((done) => waits.push({ delayMs, done })),
    onRefused: () => {
      seen.refused += 1;
    },
    onReload: () => {
      seen.reloads += 1;
    },
    onRestarted: () => {
      seen.restarts += 1;
    },
    onSites: (sites) => seen.sites.push(sites),
    onLink: (link) => seen.links.push(link),
  });
  const first = wires[0];
  assert.ok(first !== undefined, 'a socket is dialled at once');
  return {
    wire: first,
    wires,
    seen,
    transport,
    /** Lets the pause the transport is in run out, and the question that follows it be answered. */
    tick: async (): Promise<number> => {
      const wait = waits.shift();
      assert.ok(wait !== undefined, 'the transport is waiting');
      wait.done();
      await settle();
      return wait.delayMs;
    },
    waitsLeft: () => waits.length,
  };
}

/** Lets promise callbacks already owed run: the transport's loop moves on between two steps of the test. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

test('the page is told when its server is lost and when it is back, and can ask for it now', async () => {
  const { wire, wires, seen, transport, waitsLeft } = world();
  wire.open();
  assert.deepEqual(seen.links, ['open']);
  wire.close();
  assert.deepEqual(seen.links, ['open', 'lost']);
  assert.equal(waitsLeft(), 1, 'it waits before it asks');
  // "Try again": the question goes out at once, though the pause has not run out, and the next pause is the first again.
  transport.retry();
  await settle();
  assert.equal(waitsLeft(), 2, 'asked, answered "gone", and waiting again');
  seen.server = 'ready';
  transport.retry();
  await settle();
  assert.equal(wires.length, 2, 'dialled again');
  wires[1]?.open();
  assert.deepEqual(seen.links, ['open', 'lost', 'open']);
  // With the server there, asking again does nothing.
  transport.retry();
  await settle();
  assert.equal(wires.length, 2);
});

test('the sites’ own addresses reach the page as they were said', () => {
  const { wire, seen } = world();
  wire.open();
  const sites = [{ framed: 'http://127.0.0.1:47611', own: 'http://localhost:4321' }];
  wire.answer({ kind: 'sites', sites });
  assert.deepEqual(seen.sites, [sites]);
});

test('calls made before the socket opens go out in order when it does, and each gets its own answer', async () => {
  const { wire, transport } = world();
  const first = transport.invoke('settings:get', undefined);
  const second = transport.invoke('page:read', '/site/src/pages/index.astro');
  transport.send('terminal:input', { id: 't1', data: 'a' });
  assert.deepEqual(wire.sent, []);
  wire.open();
  assert.deepStrictEqual(wire.sent, [
    { kind: 'invoke', id: 0, channel: 'settings:get', payload: undefined },
    { kind: 'invoke', id: 1, channel: 'page:read', payload: '/site/src/pages/index.astro' },
    { kind: 'send', channel: 'terminal:input', payload: { id: 't1', data: 'a' } },
  ]);
  // Answered out of order, with bytes in one answer (a binary frame).
  wire.answer({ kind: 'result', id: 1, ok: true, value: { source: 'x', bytes: Uint8Array.from([1, 2, 3]) } });
  wire.answer({ kind: 'result', id: 0, ok: true, value: { theme: 'dark' } });
  assert.deepStrictEqual(await second, { source: 'x', bytes: Uint8Array.from([1, 2, 3]) });
  assert.deepStrictEqual(await first, { theme: 'dark' });
  // An answer nobody waits for changes nothing.
  wire.answer({ kind: 'result', id: 1, ok: true, value: 'again' });
  wire.answer({ kind: 'result', id: 99, ok: true, value: 'stray' });
});

test('a handler that threw rejects its call with the error it threw', async () => {
  const { wire, transport } = world();
  wire.open();
  const call = transport.invoke('page:read', '/missing');
  wire.answer({ kind: 'result', id: 0, ok: false, error: new Error("No handler registered for 'page:read'") });
  await assert.rejects(call, /No handler registered for 'page:read'/);
});

test('a pushed event reaches its subscribers until they unsubscribe, and the order to start over is passed on', () => {
  const { wire, seen, transport } = world();
  wire.open();
  const heard: unknown[] = [];
  const offFirst = transport.on('assets:changed', (payload) => heard.push(['first', payload]));
  transport.on('assets:changed', (payload) => heard.push(['second', payload]));
  transport.on('css:changed', (payload) => heard.push(['css', payload]));
  wire.answer({ kind: 'event', channel: 'assets:changed', payload: undefined });
  offFirst();
  wire.answer({ kind: 'event', channel: 'assets:changed', payload: 7 });
  wire.answer({ kind: 'event', channel: 'nobody:listens', payload: 1 });
  assert.deepStrictEqual(heard, [
    ['first', undefined],
    ['second', undefined],
    ['second', 7],
  ]);
  assert.equal(seen.reloads, 0);
  wire.answer({ kind: 'reload' });
  assert.equal(seen.reloads, 1);
});

test('the bridge built from the table calls, sends and subscribes over the socket', async () => {
  const { wire, transport } = world();
  const bridge = buildBridge(transport, { platform: 'linux', getFilePath: () => undefined });
  wire.open();
  const settings = bridge.settings();
  bridge.terminalInput('t1', 'ls\n');
  const [call, keystroke] = wire.sent;
  assert.ok(call !== undefined && call.kind === 'invoke');
  assert.equal(call.channel, 'settings:get');
  assert.deepStrictEqual(keystroke, { kind: 'send', channel: 'terminal:input', payload: { id: 't1', data: 'ls\n' } });
  wire.answer({ kind: 'result', id: call.id, ok: true, value: { locale: 'en' } });
  assert.deepStrictEqual(await settings, { locale: 'en' });
  let undone = 0;
  bridge.onMenu('undo', () => {
    undone += 1;
  });
  // A menu command raised on the page itself, as a key binding raises it.
  assert.equal(transport.deliver('menu:undo', undefined), 'heard');
  assert.equal(transport.deliver('menu:redo', undefined), 'unheard');
  assert.equal(undone, 1);
});

test('a channel the page answers itself never reaches the server', async () => {
  const asked: unknown[] = [];
  const { wire, transport } = world({
    'native:undo': (payload) => {
      asked.push(payload);
      return { ok: true };
    },
  });
  wire.open();
  assert.deepStrictEqual(await transport.invoke('native:undo', undefined), { ok: true });
  assert.deepEqual(asked, [undefined]);
  assert.deepEqual(wire.sent, []);
});

test('when the socket closes, waiting calls fail with a sentence that says so and later calls fail at once', async () => {
  const { wire, wires, transport, waitsLeft } = world();
  wire.open();
  const waiting = transport.invoke('page:read', '/site/a.astro');
  const alsoWaiting = transport.invoke('settings:get', undefined);
  wire.close();
  await assert.rejects(waiting, CONNECTION_LOST);
  await assert.rejects(alsoWaiting, CONNECTION_LOST);
  const before = wire.sent.length;
  await assert.rejects(transport.invoke('settings:get', undefined), CONNECTION_LOST);
  // A one-way message has nobody to go to, and a second close is not a second loss: one pause is running, not two.
  transport.send('terminal:input', { id: 't1', data: 'a' });
  transport.report('boot:first-frame', undefined);
  wire.close();
  assert.equal(wire.sent.length, before);
  assert.equal(waitsLeft(), 1);
  assert.equal(wires.length, 1, 'nothing is dialled before the server answers');
});

test('a socket that never opened fails what was queued for it', async () => {
  const { wire, transport } = world();
  const queued = transport.invoke('settings:get', undefined);
  wire.close();
  await assert.rejects(queued, CONNECTION_LOST);
  wire.open();
  assert.deepEqual(wire.sent, []);
});

test('the page asks a lost server less and less often, dials when it answers, and goes on without starting over', async () => {
  const { wire, wires, seen, transport, tick, waitsLeft } = world();
  wire.open();
  const heard: unknown[] = [];
  transport.on('assets:changed', (payload) => heard.push(payload));
  wire.close();
  const waited: number[] = [];
  for (let round = 0; round < 6; round += 1) {
    waited.push(await tick());
    assert.equal(wires.length, 1, 'a server that is gone is not dialled');
  }
  seen.server = 'ready';
  waited.push(await tick());
  assert.deepEqual(waited, [250, 500, 1000, 2000, 4000, 5000, 5000]);
  const second = wires[1];
  assert.ok(second !== undefined && wires.length === 2, 'one socket is dialled once the server answers');
  assert.equal(waitsLeft(), 0);
  // A call made while the new socket opens waits for it; the subscription from before the loss still hears.
  const call = transport.invoke('settings:get', undefined);
  second.open();
  const [sent] = second.sent;
  assert.ok(sent !== undefined && sent.kind === 'invoke');
  // The socket that was replaced says nothing more to this page, whatever arrives on it.
  wire.answer({ kind: 'result', id: sent.id, ok: true, value: 'from the old socket' });
  wire.answer({ kind: 'event', channel: 'assets:changed', payload: 'old' });
  second.answer({ kind: 'result', id: sent.id, ok: true, value: { locale: 'en' } });
  second.answer({ kind: 'event', channel: 'assets:changed', payload: 'new' });
  assert.deepStrictEqual(await call, { locale: 'en' });
  assert.deepEqual(heard, ['new']);
  assert.equal(seen.refused, 0);
  assert.equal(seen.reloads, 0);
  // A later loss starts from the short pause again.
  second.close();
  assert.equal(await tick(), 250);
});

test('a server that was started again is said to the page, which is not told to start over and whose calls are answered', async () => {
  const { wire, wires, seen, transport, tick } = world();
  wire.open();
  const lost = transport.invoke('settings:get', undefined);
  wire.close();
  await assert.rejects(lost, CONNECTION_LOST);
  seen.server = 'ready';
  await tick();
  const second = wires[1];
  assert.ok(second !== undefined);
  second.open();
  second.answer({ kind: 'restarted' });
  assert.equal(seen.restarts, 1);
  assert.equal(seen.reloads, 0);
  assert.equal(seen.refused, 0);
  const call = transport.invoke('settings:get', undefined);
  const sent = second.sent.at(-1);
  assert.ok(sent !== undefined && sent.kind === 'invoke');
  second.answer({ kind: 'result', id: sent.id, ok: true, value: { locale: 'en' } });
  assert.deepStrictEqual(await call, { locale: 'en' });
});

test('a server that no longer knows the page is reported once and never dialled', async () => {
  const { wire, wires, seen, tick, waitsLeft } = world();
  wire.open();
  wire.close();
  await tick();
  seen.server = 'refuses';
  await tick();
  assert.equal(seen.refused, 1);
  assert.equal(wires.length, 1);
  assert.equal(waitsLeft(), 0, 'nothing more is asked');
});

const key = (name: string) => ({ key: name, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false });

test('a menu key stops at the page only when the page handled it', () => {
  const ran: string[] = [];
  const edits = createNativeEdits({ run: (command) => ran.push(command), pasteText: () => Promise.resolve(void ran.push('pasteText')) });
  const nativeUndo = edits.local['native:undo'];
  assert.ok(nativeUndo !== undefined);
  const raised: string[] = [];
  const handle = (name: string, onRaise: () => 'heard' | 'unheard') =>
    handleMenuKey(key(name), {
      platform: 'linux',
      edits,
      raise: (command) => {
        raised.push(command);
        return onRaise();
      },
    });
  // The page's own undo ran: the browser must not also undo.
  assert.equal(
    handle('z', () => 'heard'),
    'stop',
  );
  // The page's handler found focus in a text field and asked for the field's own undo: the key is the browser's,
  // and nothing was run by hand, or the field would undo twice.
  assert.equal(
    handle('z', () => {
      nativeUndo(undefined);
      return 'heard';
    }),
    'pass',
  );
  assert.deepEqual(ran, []);
  // Nothing on screen listens (⌘R on the start screen): the browser reloads the tab.
  assert.equal(
    handle('r', () => 'unheard'),
    'pass',
  );
  // Not a menu key: nothing is raised.
  assert.equal(
    handle('k', () => 'heard'),
    'pass',
  );
  assert.deepEqual(raised, ['undo', 'undo', 'refreshPreview']);
  // The other keyboard's modifier is not this keyboard's shortcut.
  assert.equal(handleMenuKey({ ...key('z'), ctrlKey: false, metaKey: true }, { platform: 'linux', edits, raise: () => 'heard' }), 'pass');
});

test('an editing command asked for outside a key press is run on the document', () => {
  const ran: string[] = [];
  const edits = createNativeEdits({ run: (command) => ran.push(command), pasteText: () => Promise.resolve(void ran.push('pasteText')) });
  for (const command of ['undo', 'redo', 'copy', 'paste']) {
    const answer = edits.local[`native:${command}`];
    assert.ok(answer !== undefined, command);
    assert.deepStrictEqual(answer(undefined), { ok: true });
  }
  assert.deepEqual(ran, ['undo', 'redo', 'copy', 'pasteText']);
  // A handler that threw must not leave later requests treated as part of a key press.
  assert.throws(() =>
    edits.during(() => {
      throw new Error('handler failed');
    }),
  );
  edits.local['native:copy']?.(undefined);
  assert.deepEqual(ran, ['undo', 'redo', 'copy', 'pasteText', 'copy']);
});
