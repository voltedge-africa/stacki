// Goal: the registry over WebSockets gives the services what Electron's `ipcMain` gave them: a call reaches its
// handler and is answered once (its value, or the error it threw), a one-way message reaches its listener, an event
// reaches every page, and everything leaves in the order it was sent, with the preview's addresses swapped on the
// way out and back on the way in. A page whose connection dropped is given what it missed, or told to start over.
// Method: the registry from the build with stand-in connections that keep what was sent to them; every message
// goes through the real codec and the real parsers.
import assert from 'node:assert/strict';
import { test, vi } from 'vite-plus/test';
import { createPageChannels, type PageChannelOptions } from '#dist/electron/http/pageChannels.js';
import type { WebSocketConnection, WebSocketListeners } from '#dist/electron/http/webSocket.js';
import { decodeWire, encodeWire } from '#dist/shared/ipc/wireCodec.js';
import { parseServerMessage, type ClientMessage, type ServerMessage } from '#dist/shared/ipc/wireProtocol.js';

interface Page {
  readonly connection: WebSocketConnection;
  /** What the server sent this page, decoded and parsed as the page does. */
  readonly received: ServerMessage[];
  readonly closedWith: number[];
  /** Sends as the page would. */
  readonly say: (message: ClientMessage) => void;
  readonly sayRaw: (data: string | Uint8Array) => void;
  readonly leave: () => void;
}

function page(): Page {
  const received: ServerMessage[] = [];
  const closedWith: number[] = [];
  let listeners: WebSocketListeners | undefined = undefined;
  const connection: WebSocketConnection = {
    send: (data) => received.push(parseServerMessage(decodeWire(data))),
    close: (code) => closedWith.push(code),
    listen: (given) => {
      listeners = given;
    },
  };
  const heard = (): WebSocketListeners => {
    assert.ok(listeners !== undefined, 'the registry listens to a page it was given');
    return listeners;
  };
  return {
    connection,
    received,
    closedWith,
    say: (message) => heard().onMessage(encodeWire(message)),
    sayRaw: (data) => heard().onMessage(data),
    leave: () => heard().onClose(),
  };
}

const QUIET: PageChannelOptions = {
  toPage: (text) => text,
  toServer: (text) => text,
  beforeSend: () => undefined,
  onBootSave: () => undefined,
  onFirstFrame: () => undefined,
  onPagesChanged: () => undefined,
};

/** Lets every promise that is already settled run its reactions. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('a call reaches its handler with the payload and no window, and is answered once with its value', async () => {
  const channels = createPageChannels(QUIET);
  const seen: unknown[] = [];
  channels.handle('page:read', (caller, input) => {
    seen.push(caller.sender, input);
    return { ok: true, text: 'the page', missing: undefined };
  });
  channels.handle('page:later', async () => 'eventually');
  const tab = page();
  channels.connect(tab.connection);
  tab.say({ kind: 'invoke', id: 1, channel: 'page:read', payload: '/site/src/pages/index.astro' });
  tab.say({ kind: 'invoke', id: 2, channel: 'page:later', payload: undefined });
  await settled();
  assert.deepStrictEqual(seen, [undefined, '/site/src/pages/index.astro']);
  assert.deepStrictEqual(tab.received, [
    { kind: 'result', id: 1, ok: true, value: { ok: true, text: 'the page', missing: undefined } },
    { kind: 'result', id: 2, ok: true, value: 'eventually' },
  ]);
});

test('a handler that throws, rejects, or is not there fails the call with words the page can read', async () => {
  const channels = createPageChannels(QUIET);
  channels.handle('throws', () => {
    throw new Error('Refusing to touch a file outside the open project.');
  });
  channels.handle('rejects', () => Promise.reject(new Error('later, and no')));
  channels.handle('throws-text', () => {
    // eslint-disable-next-line typescript/only-throw-error -- A handler may throw anything; the registry must still fail the call.
    throw 'plain words';
  });
  const tab = page();
  channels.connect(tab.connection);
  for (const [id, channel] of [
    [1, 'throws'],
    [2, 'rejects'],
    [3, 'throws-text'],
    [4, 'nobody:home'],
  ] as const) {
    tab.say({ kind: 'invoke', id, channel, payload: undefined });
  }
  await settled();
  const messages = tab.received.map((message) => (message.kind === 'result' && !message.ok ? message.error.message : 'answered'));
  // Each call is answered; which answer leaves first is not promised between calls.
  assert.deepStrictEqual(
    new Set(messages),
    new Set(["No handler registered for 'nobody:home'", 'Refusing to touch a file outside the open project.', 'later, and no', 'plain words']),
  );
  assert.equal(messages.length, 4);
});

test('one-way messages reach their listeners, and the boot path its two', () => {
  const saved: string[] = [];
  let frames = 0;
  const channels = createPageChannels({ ...QUIET, onBootSave: (text) => saved.push(text), onFirstFrame: () => (frames += 1) });
  const typed: unknown[] = [];
  channels.on('terminal:input', (_caller, input) => typed.push(input));
  const tab = page();
  channels.connect(tab.connection);
  tab.say({ kind: 'send', channel: 'terminal:input', payload: { id: 't1', data: 'ls\r' } });
  tab.say({ kind: 'send', channel: 'boot:save', payload: '{"projectPath":"/site"}' });
  tab.say({ kind: 'send', channel: 'boot:save', payload: { not: 'text' } });
  tab.say({ kind: 'send', channel: 'boot:first-frame', payload: undefined });
  // A one-way channel nobody registered is dropped, as Electron drops it.
  tab.say({ kind: 'send', channel: 'ai:ack', payload: { chars: 3 } });
  assert.deepStrictEqual(typed, [{ id: 't1', data: 'ls\r' }]);
  assert.deepStrictEqual(saved, ['{"projectPath":"/site"}']);
  assert.equal(frames, 1);
  assert.deepStrictEqual(tab.received, []);
});

test('an event reaches every page that is connected, and none that has left', () => {
  const counts: number[] = [];
  const channels = createPageChannels({ ...QUIET, onPagesChanged: (pages) => counts.push(pages) });
  const first = page();
  const second = page();
  channels.connect(first.connection);
  channels.connect(second.connection);
  channels.send('fs:changed', { files: ['/site/src/pages/index.astro'] });
  second.leave();
  channels.send('dev:log', 'ready in 300 ms');
  const changed: ServerMessage = { kind: 'event', channel: 'fs:changed', payload: { files: ['/site/src/pages/index.astro'] } };
  assert.deepStrictEqual(first.received, [changed, { kind: 'event', channel: 'dev:log', payload: 'ready in 300 ms' }]);
  assert.deepStrictEqual(second.received, [changed]);
  assert.deepStrictEqual(counts, [1, 2, 1]);
  assert.equal(channels.pages(), 1);
  channels.reloadPages();
  assert.deepStrictEqual(first.received.at(-1), { kind: 'reload' });
});

test('a page that sends what is not a message is closed, and nothing is done for it', () => {
  const channels = createPageChannels(QUIET);
  let called = 0;
  channels.handle('page:read', () => (called += 1));
  for (const data of [
    'not a frame',
    encodeWire({ kind: 'event', channel: 'fs:changed', payload: {} }),
    encodeWire({ kind: 'send', channel: 'page:read', payload: 'x' }),
  ]) {
    const tab = page();
    channels.connect(tab.connection);
    tab.sayRaw(data);
    assert.deepStrictEqual(tab.closedWith, [1002]);
  }
  assert.equal(called, 0);
});

test('the preview addresses are swapped in what leaves and swapped back in what arrives', async () => {
  const site = 'http://127.0.0.1:4321';
  const proxy = 'http://127.0.0.1:47611';
  const channels = createPageChannels({
    ...QUIET,
    toPage: (text) => (text.startsWith(site) ? proxy + text.slice(site.length) : text),
    toServer: (text) => (text.startsWith(proxy) ? site + text.slice(proxy.length) : text),
  });
  const asked: unknown[] = [];
  channels.handle('dev:start', () => ({ url: site }));
  channels.handle('dev:inspect', (_caller, input) => {
    asked.push(input);
    return 'ok';
  });
  const tab = page();
  channels.connect(tab.connection);
  tab.say({ kind: 'invoke', id: 1, channel: 'dev:start', payload: '/site' });
  tab.say({ kind: 'invoke', id: 2, channel: 'dev:inspect', payload: `${proxy}/about/` });
  channels.send('dev:preview-failed', `${site}/broken/`);
  await settled();
  assert.deepStrictEqual(asked, [`${site}/about/`], 'the services see the site by its own address');
  assert.deepStrictEqual(tab.received, [
    { kind: 'event', channel: 'dev:preview-failed', payload: `${proxy}/broken/` },
    { kind: 'result', id: 1, ok: true, value: { url: proxy } },
    { kind: 'result', id: 2, ok: true, value: 'ok' },
  ]);
});

test('when something must be waited for before a message, every later message waits behind it, in order', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waits = 0;
  const channels = createPageChannels({
    ...QUIET,
    // The second message has to wait (a proxy is opening); the others have nothing of their own to wait for.
    beforeSend: () => {
      waits += 1;
      return waits === 2 ? gate : undefined;
    },
  });
  const tab = page();
  channels.connect(tab.connection);
  channels.send('dev:log', 'one');
  channels.send('dev:log', 'two');
  channels.send('dev:log', 'three');
  await settled();
  assert.deepStrictEqual(
    tab.received.map((message) => (message.kind === 'event' ? message.payload : undefined)),
    ['one'],
  );
  release();
  await settled();
  await settled();
  assert.deepStrictEqual(
    tab.received.map((message) => (message.kind === 'event' ? message.payload : undefined)),
    ['one', 'two', 'three'],
  );
  // With the wait over, a message leaves at once again.
  channels.send('dev:log', 'four');
  assert.equal(tab.received.length, 4);
});

test('closing closes every page', () => {
  const channels = createPageChannels(QUIET);
  const first = page();
  const second = page();
  channels.connect(first.connection);
  channels.connect(second.connection);
  channels.close();
  assert.deepStrictEqual([first.closedWith, second.closedWith], [[1001], [1001]]);
});

test('a page that lost its connection is given what it missed, in order, before anything new', async () => {
  const channels = createPageChannels(QUIET);
  const before = page();
  const other = page();
  channels.connect(before.connection, { client: 'tab', name: 'mine', visit: 'first' });
  channels.connect(other.connection, { client: 'tab', name: 'other', visit: 'first' });
  before.leave();
  channels.send('dev:log', 'starting');
  channels.send('dev:log', 'ready');
  const back = page();
  channels.connect(back.connection, { client: 'tab', name: 'mine', visit: 'again' });
  channels.send('dev:log', 'after');
  await settled();
  const missed = [
    { kind: 'event', channel: 'dev:log', payload: 'starting' },
    { kind: 'event', channel: 'dev:log', payload: 'ready' },
    { kind: 'event', channel: 'dev:log', payload: 'after' },
  ];
  assert.deepStrictEqual(back.received, missed);
  assert.deepStrictEqual(other.received, missed, 'a page that stayed heard each once');
  assert.deepStrictEqual(before.received, []);

  // Given over once: the next loss begins empty.
  back.leave();
  const again = page();
  channels.connect(again.connection, { client: 'tab', name: 'mine', visit: 'again' });
  await settled();
  assert.deepStrictEqual(again.received, []);
});

test('a page that stayed away too long starts over, and a new page never does', async (context) => {
  const timers = vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  context.onTestFinished(() => void vi.useRealTimers());
  const channels = createPageChannels(QUIET);
  const before = page();
  channels.connect(before.connection, { client: 'tab', name: 'mine', visit: 'first' });
  before.leave();
  channels.send('dev:log', 'missed');
  timers.advanceTimersByTime(60_000);
  const back = page();
  channels.connect(back.connection, { client: 'tab', name: 'mine', visit: 'again' });
  const fresh = page();
  channels.connect(fresh.connection, { client: 'tab', name: 'new', visit: 'first' });
  await settled();
  assert.deepStrictEqual(back.received, [{ kind: 'reload' }]);
  assert.deepStrictEqual(fresh.received, []);
});

test('a page that had its connection with an earlier launch is told the server was started again, once, and does not start over', async () => {
  const channels = createPageChannels(QUIET);
  const back = page();
  // `again`: the page had a socket before. This launch never held it, so an earlier one did.
  channels.connect(back.connection, { client: 'tab', name: 'kept-open', visit: 'again' });
  await settled();
  assert.deepStrictEqual(back.received, [{ kind: 'restarted' }]);

  // From here on it is a page of this launch: a short loss gives it what it missed, and nothing else.
  back.leave();
  channels.send('dev:log', 'missed');
  const second = page();
  channels.connect(second.connection, { client: 'tab', name: 'kept-open', visit: 'again' });
  await settled();
  assert.deepStrictEqual(second.received, [{ kind: 'event', channel: 'dev:log', payload: 'missed' }]);

  // A page that does not say which it is cannot be told from one that stayed away: it starts over, as before.
  const unnamed = page();
  channels.connect(unnamed.connection, { client: 'tab', visit: 'again' });
  await settled();
  assert.deepStrictEqual(unnamed.received, [{ kind: 'reload' }]);
});
