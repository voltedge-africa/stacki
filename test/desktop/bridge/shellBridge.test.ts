// Goal: the bridge the server calls turns each native service into a value, and says "no shell" as a value too.
// Method: the real client against a fake Neutralino that speaks its protocol over a real WebSocket and enforces the real
// configuration's allow list (test/helpers/fakeNeutralino.mts). No window opens.

import assert from 'node:assert/strict';
import { onTestFinished, test } from 'vite-plus/test';
import { createShellBridge, createShellEvents, type AttachedShell, type ShellBridge, type ShellEvent } from '../../../desktop/bridge/shellBridge.ts';
import { connectToShell } from '../../../desktop/bridge/shellConnection.ts';
import { startFakeNeutralino, type FakeNeutralino, type FakeOptions, type NativeCall } from '../../helpers/fakeNeutralino.mts';
import { waitFor } from '../../helpers/waitFor.mts';

interface Attached {
  readonly fake: FakeNeutralino;
  readonly bridge: ShellBridge;
  readonly events: readonly ShellEvent[];
}

async function attach(answer: (call: NativeCall) => unknown = () => undefined): Promise<Attached> {
  return await attachTo({ answer });
}

async function attachTo(options: FakeOptions): Promise<Attached> {
  const fake = await startFakeNeutralino(options);
  onTestFinished(fake.close);
  const events = createShellEvents();
  const seen: ShellEvent[] = [];
  events.listen((event) => seen.push(event));
  const connection = await connectToShell(fake.port, { isShellRunning: () => true, onEvent: events.emit });
  assert.ok(connection.ok);
  // No process of its own, so nothing here may ask to have it stopped.
  let shell: AttachedShell | undefined = { connection: connection.value, process: { pid: 2 ** 30, startedAt: undefined } };
  events.listen((event) => {
    if (event.kind === 'gone') {
      shell = undefined;
    }
  });
  return { fake, bridge: createShellBridge(events, () => shell), events: seen };
}

const value = <T>(kept: T): { readonly ok: true; readonly value: T } => ({ ok: true, value: kept });
const DETACHED = { ok: false, error: { kind: 'detached' } };

test('pickers return the choice, and a canceled dialog is not an error', async () => {
  const answers: Record<string, unknown> = { 'os.showFolderDialog': '/home/me/site', 'os.showOpenDialog': ['/a.png', '/b, c.png'], 'os.showSaveDialog': '' };
  const { fake, bridge } = await attach((call) => answers[call.method]);
  assert.deepEqual(await bridge.pickFolder({ title: 'Open', startAt: '/home/me' }), value('/home/me/site'));
  const filters = [{ name: 'Images', extensions: ['png'] }];
  assert.deepEqual(await bridge.pickFiles({ title: 'Add', filters, choose: 'many' }), value(['/a.png', '/b, c.png']));
  assert.deepEqual(await bridge.pickSaveFile({ title: 'Save' }), value(undefined));
  assert.deepEqual(fake.calls, [
    { method: 'os.showFolderDialog', data: { title: 'Open', defaultPath: '/home/me' } },
    { method: 'os.showOpenDialog', data: { title: 'Add', filters, multiSelections: true } },
    { method: 'os.showSaveDialog', data: { title: 'Save' } },
  ]);
});

test('the window, the clipboard and the tray use only methods the configuration allows', async () => {
  const { fake, bridge } = await attach((call) => {
    switch (call.method) {
      case 'window.getSize':
        return { width: 1100, height: 700, minWidth: 1024 };
      case 'window.getPosition':
        return { x: -5, y: 9 };
      case 'clipboard.readText':
        return 'text';
      default:
        return false;
    }
  });
  const { window } = bridge;
  const outcomes = [
    await window.show(),
    await window.minimize(),
    await window.maximize(),
    await window.unmaximize(),
    await window.setFullScreen('on'),
    await window.setFullScreen('off'),
    await window.setTitle('Site'),
    await window.focus(),
    await window.setBounds({ x: 1, y: 2, width: 1100, height: 700 }),
    await bridge.writeClipboardText('text'),
    await bridge.setTray([{ id: 'open', text: 'Open Webstudio' }]),
  ];
  assert.ok(
    outcomes.every((outcome) => outcome.ok),
    JSON.stringify(outcomes),
  );
  assert.deepEqual(await window.isMaximized(), value(false));
  assert.deepEqual(await window.isFullScreen(), value(false));
  assert.deepEqual(await window.getBounds(), value({ x: -5, y: 9, width: 1100, height: 700 }));
  assert.deepEqual(await bridge.readClipboardText(), value('text'));
  const resized = fake.calls.find((call) => call.method === 'window.setSize');
  assert.deepEqual(resized?.data, { width: 1100, height: 700, minWidth: 1024, minHeight: 640 }, 'the minimum goes with every size, or Neutralino forgets it');
});

test('a size that was undone is asked for again, by way of another one', async () => {
  const asked: unknown[] = [];
  const { bridge } = await attach((call) => {
    if (call.method === 'window.setSize') {
      asked.push(Reflect.get(Object(call.data), 'width'));
    }
    // The first request was undone by the window manager, which was still ending the maximized state.
    return call.method === 'window.getSize' ? { width: asked.length > 1 ? 1100 : 1440, height: asked.length > 1 ? 700 : 900 } : undefined;
  });
  assert.ok((await bridge.window.setBounds({ x: 0, y: 0, width: 1100, height: 700 })).ok);
  assert.deepEqual(asked, [1100, 1101, 1100]);
});

test('a method outside the allow list is refused as a value', async () => {
  const fake = await startFakeNeutralino();
  onTestFinished(fake.close);
  const connection = await connectToShell(fake.port, { isShellRunning: () => true, onEvent: () => undefined });
  assert.ok(connection.ok);
  const outcome = await connection.value.call('os.execCommand', { command: 'id' });
  assert.ok(!outcome.ok && outcome.error.kind === 'refused' && outcome.error.code === 'NE_RT_NATPRME', JSON.stringify(outcome));
});

test('a call waits for the dialog before it, and is not sent back to back', async () => {
  let choose: (folder: string) => void = () => undefined;
  const { fake, bridge } = await attach((call) => (call.method === 'os.showFolderDialog' ? new Promise((resolve) => (choose = resolve)) : undefined));
  const picked = bridge.pickFolder({ title: 'Open' });
  const titled = bridge.window.setTitle('Later');
  await waitFor({ what: 'the dialog', read: () => fake.calls.length, until: (count) => count === 1 });
  choose('/site');
  assert.deepEqual(await picked, value('/site'));
  assert.equal(fake.calls.length, 1, 'the next call keeps its distance from the one before (GTK is not made for two threads)');
  assert.ok((await titled).ok);
});

test('events arrive in the words of the bridge', async () => {
  const { fake, events } = await attach();
  fake.emit('windowClose');
  fake.emit('windowFullScreenEnter');
  fake.emit('newWindowRequest', 'https://example.com/');
  fake.emit('trayMenuItemClicked', { id: 'open', text: 'Open Webstudio' });
  fake.emit('extClientConnect', 'webstudioServer');
  await waitFor({ what: 'the events', read: () => events.length, until: (count) => count >= 5 });
  assert.deepEqual(events, [
    { kind: 'focus' },
    { kind: 'closeRequested' },
    { kind: 'fullScreen', state: 'on' },
    { kind: 'openRequested', url: 'https://example.com/' },
    { kind: 'trayItem', id: 'open' },
  ]);
});

test('a window that goes answers what was waiting, and everything after it, with "detached"', async () => {
  const { fake, bridge, events } = await attach(() => new Promise(() => undefined));
  const picked = bridge.pickFolder({ title: 'Open' });
  await waitFor({ what: 'the dialog', read: () => fake.calls.length, until: (count) => count === 1 });
  fake.drop();
  assert.deepEqual(await picked, DETACHED);
  assert.equal(events.at(-1)?.kind, 'gone');
  assert.equal(bridge.isAttached(), false);
  assert.deepEqual(await bridge.window.focus(), DETACHED);
  assert.deepEqual(await bridge.openExternal('https://example.com/'), DETACHED, 'a browser tab must not open windows on the computer the server runs on');
  assert.deepEqual(await bridge.showInFileManager('/'), DETACHED);
  assert.deepEqual(bridge.window.close(), DETACHED);
  await bridge.quit();
});

test('no connection is made with a token that somebody else took first', async () => {
  const fake = await startFakeNeutralino();
  onTestFinished(fake.close);
  await (await fetch(`http://127.0.0.1:${fake.port}/__neutralino_globals.js`)).text();
  const connection = await connectToShell(fake.port, { isShellRunning: () => true, onEvent: () => undefined });
  assert.ok(!connection.ok && connection.error.kind === 'refused' && connection.error.code === 'token');
});

test('a shell that has ended is not waited for', async () => {
  const fake = await startFakeNeutralino();
  await fake.close();
  assert.deepEqual(await connectToShell(fake.port, { isShellRunning: () => false, onEvent: () => undefined }), DETACHED);
});

test('a shell that can start its page again is asked whether once, then for each new page', async () => {
  const { fake, bridge } = await attach();
  assert.deepEqual(await bridge.freshPage('http://127.0.0.1:1/?a'), value(undefined));
  assert.deepEqual(await bridge.freshPage('http://127.0.0.1:1/?b'), value(undefined));
  assert.deepEqual(fake.calls, [
    { method: 'window.freshPage', data: {} },
    { method: 'window.freshPage', data: { url: 'http://127.0.0.1:1/?a' } },
    { method: 'window.freshPage', data: { url: 'http://127.0.0.1:1/?b' } },
  ]);
});

test('the released program has no such method: unsupported, and it is not asked again', async () => {
  const { fake, bridge } = await attachTo({
    refuse: () => ({ code: 'NE_RT_NATNTIM', message: 'window.freshPage is not implemented' }),
  });
  const unsupported = { ok: false, error: { kind: 'unsupported' } };
  assert.deepEqual(await bridge.freshPage('http://127.0.0.1:1/'), unsupported);
  assert.deepEqual(await bridge.freshPage('http://127.0.0.1:1/'), unsupported);
  assert.equal(fake.calls.length, 1);
});
