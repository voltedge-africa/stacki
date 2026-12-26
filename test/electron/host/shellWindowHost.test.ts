// Goal: a picker, a copy and a window command go to whoever the person is looking at. In the desktop shell's own page
// the system's dialog and clipboard are used; a browser's tab open beside it is asked itself; and so is the shell's
// page when the window has gone or cannot show its dialog.
// Methodology: the real Node host with a stand-in shell that writes down what it was asked and answers what the test
// says, and stand-in questions to a page. No window, no dialog and no keyring.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import type { DesktopShell } from '#dist/electron/host/desktopShell.js';
import { nodePlatformHost } from '#dist/electron/host/nodeHost.js';
import type { PlatformHost } from '#dist/electron/host/platformHost.js';

type FolderAnswer = Awaited<ReturnType<DesktopShell['pickFolder']>>;
type FreshAnswer = Awaited<ReturnType<DesktopShell['freshPage']>>;

interface World {
  readonly host: PlatformHost;
  /** What the shell and the page were asked, in order. */
  readonly asked: string[];
  readonly state: { client: 'tab' | 'shell' | undefined; attached: boolean; folder: FolderAnswer; fresh: FreshAnswer };
}

const nothing = (): void => undefined;

async function world(context: TestContext): Promise<World> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-shell-host-'));
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const asked: string[] = [];
  const state: World['state'] = {
    client: 'shell',
    attached: true,
    folder: { ok: true, value: '/chosen/in/the/window' },
    fresh: { ok: true, value: undefined },
  };
  const done = { ok: true, value: undefined } as const;
  const noted = (what: string) => () => {
    asked.push(`shell: ${what}`);
    return Promise.resolve(done);
  };
  const shell: DesktopShell = {
    isAttached: () => state.attached,
    pickFolder: ({ title, startAt }) => {
      asked.push(`shell: folder ${title} ${String(startAt)}`);
      return Promise.resolve(state.folder);
    },
    pickFiles: ({ choose, filters }) => {
      asked.push(`shell: files ${choose} ${JSON.stringify(filters)}`);
      return Promise.resolve({ ok: true, value: choose === 'many' ? ['/a.png', '/b.png'] : [] });
    },
    showInFileManager: noted('show'),
    freshPage: (url) => {
      asked.push(`shell: fresh page ${url}`);
      return Promise.resolve(state.fresh);
    },
    openExternal: noted('open'),
    writeClipboardText: (text) => {
      asked.push(`shell: copy ${text}`);
      return Promise.resolve(done);
    },
    window: {
      minimize: noted('minimize'),
      maximize: noted('maximize'),
      unmaximize: noted('unmaximize'),
      isMaximized: () => Promise.resolve({ ok: true, value: false }),
      setFullScreen: noted('full screen'),
      isFullScreen: () => Promise.resolve({ ok: true, value: false }),
      focus: noted('focus'),
      close: () => {
        asked.push('shell: close');
        return done;
      },
    },
  };
  const host = await nodePlatformHost({
    userData: root,
    secretKey: 'file',
    appPath: root,
    page: {
      isForeground: () => true,
      reload: nothing,
      reloadKeepsProject: () => true,
      bringForward: nothing,
      ensureShown: nothing,
      edit: nothing,
      refreshChrome: nothing,
      closeAfterSettle: nothing,
      keepOpen: nothing,
    },
    asks: {
      pick: ({ title, choose }) => {
        asked.push(`page: ${choose} ${title}`);
        return Promise.resolve({ kind: 'paths', paths: ['/chosen/in/the/page'] });
      },
      notice: () => Promise.resolve({ kind: 'dismissed' }),
      open: () => Promise.resolve({ kind: 'opened' }),
      copy: (text) => {
        asked.push(`page: copy ${text}`);
        return Promise.resolve({ kind: 'copied' });
      },
      answer: () => false,
    },
    askedClient: () => state.client,
    uploadsRoot: path.join(root, 'uploads'),
    shell: () => shell,
    quit: nothing,
    updates: { current: () => assert.fail('nobody asked about updates'), act: nothing },
    openInBrowser: nothing,
  });
  return { host, asked, state };
}

test("the shell's page gets the system's pickers and clipboard, and what was chosen", async (context) => {
  const { host, asked, state } = await world(context);
  const folder = await host.dialogs.showOpenDialog({ title: 'Open', defaultPath: '/home', properties: ['openDirectory'] });
  assert.deepEqual(folder, { canceled: false, filePaths: ['/chosen/in/the/window'] });
  const files = await host.dialogs.showOpenDialog({ title: 'Images', filters: [{ name: 'Images', extensions: ['png'] }], properties: ['multiSelections'] });
  assert.deepEqual(files, { canceled: false, filePaths: ['/a.png', '/b.png'] });
  assert.deepEqual(await host.dialogs.showOpenDialog({ title: 'One', properties: ['openFile'] }), { canceled: true, filePaths: [] });
  await host.clipboard.writeText('a trail');
  assert.equal(await host.remote?.copy('from the page'), true);
  assert.deepEqual(asked, [
    'shell: folder Open /home',
    'shell: files many [{"name":"Images","extensions":["png"]}]',
    'shell: files one []',
    'shell: copy a trail',
    'shell: copy from the page',
  ]);
  // Closed by the person: that is an answer, and the page does not ask a second time.
  state.folder = { ok: true, value: undefined };
  assert.deepEqual(await host.dialogs.showOpenDialog({ title: 'Open', properties: ['openDirectory'] }), { canceled: true, filePaths: [] });
  assert.ok(!asked.some((line) => line.startsWith('page:')));
});

test("a browser's tab is asked itself, whether or not a window is open", async (context) => {
  const { host, asked, state } = await world(context);
  state.client = 'tab';
  const folder = await host.dialogs.showOpenDialog({ title: 'Open', properties: ['openDirectory'] });
  assert.deepEqual(folder, { canceled: false, filePaths: ['/chosen/in/the/page'] });
  await host.clipboard.writeText('a trail');
  assert.equal(await host.remote?.copy('from the page'), false);
  assert.deepEqual(asked, ['page: folder Open', 'page: copy a trail']);
});

test("the shell's page is asked itself when its window cannot show a dialog, and when it has gone", async (context) => {
  const { host, asked, state } = await world(context);
  state.folder = { ok: false, error: { kind: 'no-dialog' } };
  const chosen = { canceled: false, filePaths: ['/chosen/in/the/page'] };
  assert.deepEqual(await host.dialogs.showOpenDialog({ title: 'Open', properties: ['openDirectory'] }), chosen);
  state.attached = false;
  assert.deepEqual(await host.dialogs.showOpenDialog({ title: 'Again', properties: ['openDirectory'] }), chosen);
  assert.equal(await host.remote?.run('minimize'), false);
  assert.deepEqual(asked, ['shell: folder Open undefined', 'page: folder Open', 'page: folder Again']);
});

test("the menu's window commands reach the window", async (context) => {
  const { host, asked } = await world(context);
  for (const command of ['minimize', 'maximize', 'fullScreen', 'closeWindow'] as const) {
    assert.equal(await host.remote?.run(command), true);
  }
  assert.deepEqual(asked, ['shell: minimize', 'shell: maximize', 'shell: full screen', 'shell: close']);
});

test("a fresh page is the window's to give, and unsupported without one that can", async (context) => {
  const { host, asked, state } = await world(context);
  const url = 'http://127.0.0.1:1/';
  const unsupported = { ok: false, error: { kind: 'unsupported' } };
  assert.deepEqual(await host.shell.freshPage({ url }), { ok: true, value: undefined });
  assert.deepEqual(asked, [`shell: fresh page ${url}`]);
  state.fresh = { ok: false, error: { kind: 'unsupported' } };
  assert.deepEqual(await host.shell.freshPage({ url }), unsupported);
  state.fresh = { ok: false, error: { kind: 'timeout' } };
  assert.equal((await host.shell.freshPage({ url })).ok, false);
  state.attached = false;
  assert.deepEqual(await host.shell.freshPage({ url }), unsupported);
  assert.equal(asked.length, 3, 'no window, nothing asked');
});
