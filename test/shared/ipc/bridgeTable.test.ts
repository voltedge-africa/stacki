// Goal: `window.avb` is exactly the rows of the bridge table. Every invoke channel of the payload inventory is
// reachable through one method, every pushed channel of the event registry has its subscriber, and the bridge
// built from the rows carries each call, send and subscription to the transport as Electron's hand-written
// preload did: payloads untouched, positional arguments shaped, signals delivered with no argument.
// Methodology: the tables against the two registries, and `buildBridge` over a recording transport.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  BRIDGE_EVENTS,
  BRIDGE_INVOKE,
  BRIDGE_INVOKE_SHAPED,
  BRIDGE_SEND,
  SEND_CHANNELS,
  buildBridge,
  type BridgeTransport,
} from '#dist/shared/ipc/bridgeTable.js';
import { IPC_EVENTS, MENU_EVENT_NAMES } from '#dist/shared/ipc/ipcEvents.js';
import { IPC_PAYLOADS, parseIpcPayload } from '#dist/shared/ipc/ipcPayloads.js';

interface Recorded {
  readonly calls: { readonly kind: 'invoke' | 'send'; readonly channel: string; readonly payload: unknown }[];
  readonly listeners: Map<string, Set<(payload: unknown) => void>>;
  readonly transport: BridgeTransport;
}

function recordingTransport(): Recorded {
  const calls: Recorded['calls'] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    calls,
    listeners,
    transport: {
      invoke: (channel, payload) => {
        calls.push({ kind: 'invoke', channel, payload });
        return Promise.resolve(`answer:${channel}`);
      },
      send: (channel, payload) => {
        calls.push({ kind: 'send', channel, payload });
      },
      on: (channel, listener) => {
        const heard = listeners.get(channel) ?? new Set();
        listeners.set(channel, heard);
        heard.add(listener);
        return () => heard.delete(listener);
      },
    },
  };
}

const extras = { platform: 'linux', getFilePath: () => '/tmp/dropped.png' } as const;

test('every invoke channel is reached by exactly one method, and no method names a channel that is not one', () => {
  const reached = [...Object.values(BRIDGE_INVOKE), ...Object.values(BRIDGE_INVOKE_SHAPED).map((row) => row.channel)];
  assert.equal(new Set(reached).size, reached.length, 'no channel has two methods');
  assert.deepEqual([...reached].sort(), Object.keys(IPC_PAYLOADS).sort());
  assert.equal(reached.length, 463);
});

test('every pushed channel has a subscriber, and the menu family goes through onMenu', () => {
  const subscribed = Object.values(BRIDGE_EVENTS).map((row) => row.channel);
  assert.equal(new Set(subscribed).size, subscribed.length, 'no channel has two subscribers');
  const pushed = Object.keys(IPC_EVENTS);
  assert.deepEqual([...subscribed, ...MENU_EVENT_NAMES.map((name) => `menu:${name}`)].sort(), [...pushed].sort());
  assert.equal(subscribed.length, 37);
});

test('no method name is used by two tables, and the one-way channels are the ones a server accepts', () => {
  const names = [BRIDGE_INVOKE, BRIDGE_INVOKE_SHAPED, BRIDGE_SEND, BRIDGE_EVENTS].flatMap((table) => Object.keys(table));
  assert.equal(new Set([...names, 'platform', 'getFilePath', 'onMenu']).size, names.length + 3);
  assert.deepEqual(
    Object.values(BRIDGE_SEND)
      .map((row) => row.channel)
      .sort(),
    [...SEND_CHANNELS].sort(),
  );
});

test('the bridge has every row as a method, and the three members that are not rows', () => {
  const bridge = buildBridge(recordingTransport().transport, extras);
  const expected = [
    ...Object.keys(BRIDGE_INVOKE),
    ...Object.keys(BRIDGE_INVOKE_SHAPED),
    ...Object.keys(BRIDGE_SEND),
    ...Object.keys(BRIDGE_EVENTS),
    'platform',
    'getFilePath',
    'onMenu',
  ];
  assert.deepEqual(Object.keys(bridge).sort(), expected.sort());
  for (const [name, member] of Object.entries(bridge)) {
    assert.equal(typeof member, name === 'platform' ? 'string' : 'function', name);
  }
  assert.equal(bridge.platform, 'linux');
});

test('an invoke method passes its payload through untouched and answers what the transport answers', async () => {
  const recorded = recordingTransport();
  const bridge = buildBridge(recorded.transport, extras);
  const payload = { projectPath: '/site', rel: 'src/pages/index.astro' };
  assert.equal(await bridge.readSourceText(payload), 'answer:src:readText');
  assert.equal(await bridge.settings(), 'answer:settings:get');
  assert.deepEqual(recorded.calls, [
    { kind: 'invoke', channel: 'src:readText', payload },
    { kind: 'invoke', channel: 'settings:get', payload: undefined },
  ]);
  assert.equal(recorded.calls[0]?.payload, payload, 'the same object, not a copy');
});

test('positional arguments become the payload their channel parses', async () => {
  const recorded = recordingTransport();
  const bridge = buildBridge(recorded.transport, extras);
  const bytes = Uint8Array.from([137, 80, 78, 71]);
  await bridge.terminalClipboardImage(bytes, 'image/png');
  bridge.terminalInput('t1', 'ls\r');
  bridge.terminalAck('t1', 512);
  bridge.aiAck(2048);
  assert.deepEqual(recorded.calls, [
    { kind: 'invoke', channel: 'terminal:clipboardImage', payload: { bytes, mime: 'image/png' } },
    { kind: 'send', channel: 'terminal:input', payload: { id: 't1', data: 'ls\r' } },
    { kind: 'send', channel: 'terminal:ack', payload: { id: 't1', count: 512 } },
    { kind: 'send', channel: 'ai:ack', payload: { chars: 2048 } },
  ]);
  // The shaped payload is what the server's parser for that channel accepts.
  assert.deepEqual(parseIpcPayload('terminal:clipboardImage', recorded.calls[0]?.payload), { bytes: [...bytes], mime: 'image/png' });
});

test('a subscriber hears its channel until it unsubscribes; a signal is delivered with no argument', () => {
  const recorded = recordingTransport();
  const bridge = buildBridge(recorded.transport, extras);
  const heard: unknown[][] = [];
  const offData = bridge.onTerminalData((...args) => heard.push(['data', ...args]));
  const offAssets = bridge.onAssetsChanged((...args: unknown[]) => heard.push(['assets', ...args]));
  const push = (channel: string, payload: unknown): void => {
    for (const listener of recorded.listeners.get(channel) ?? []) {
      listener(payload);
    }
  };
  push('terminal:data', { id: 't1', data: 'x', at: 1 });
  push('assets:changed', {});
  push('css:changed', {});
  assert.deepEqual(heard, [['data', { id: 't1', data: 'x', at: 1 }], ['assets']]);
  offData();
  offAssets();
  push('terminal:data', { id: 't1', data: 'y', at: 2 });
  push('assets:changed', {});
  assert.equal(heard.length, 2, 'nothing is heard after unsubscribing');
});

test('onMenu subscribes to menu:<name> and forwards the payload', () => {
  const recorded = recordingTransport();
  const bridge = buildBridge(recorded.transport, extras);
  const heard: unknown[] = [];
  const off = bridge.onMenu('sound', (value) => heard.push(value));
  bridge.onMenu('undo', () => heard.push('undo'));
  assert.deepEqual([...recorded.listeners.keys()].sort(), ['menu:sound', 'menu:undo']);
  for (const listener of recorded.listeners.get('menu:sound') ?? []) {
    listener(true);
  }
  for (const listener of recorded.listeners.get('menu:undo') ?? []) {
    listener(undefined);
  }
  assert.deepEqual(heard, [true, 'undo']);
  off();
  assert.equal(recorded.listeners.get('menu:sound')?.size, 0);
});
