// Goal: what a page in a browser asks of the server in place of a native window is answered from the real disk: a
// folder of any size a page at a time, a new folder, a dropped folder recognised where it lies or put where the person
// chose, a dropped file recognised as the project's own; nothing outside the uploads is ever moved or removed as one;
// a picker, a notice and a copy are put to the page that caused them and end when it goes; preferences outlive the
// program and reach the other pages.
// Method: the handlers from the build behind the real payload parsers, over folders made for the test. The registry
// over WebSockets is the real one, with stand-in connections.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { createPreferenceStore } from '#dist/electron/app/preferenceStore.js';
import { registerPageHostHandlers } from '#dist/electron/handlers/pageHostHandlers.js';
import { createPageAsks } from '#dist/electron/host/pageAsks.js';
import { createPageChannels } from '#dist/electron/http/pageChannels.js';
import type { WebSocketConnection, WebSocketListeners } from '#dist/electron/http/webSocket.js';
import { createIpcRegistrar } from '#dist/electron/lib/ipcRegistrar.js';
import { decodeWire, encodeWire } from '#dist/shared/ipc/wireCodec.js';
import { parseServerMessage, type ClientMessage, type ServerMessage } from '#dist/shared/ipc/wireProtocol.js';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const CLOCK = { now: Date.now, setTimer: setTimeout, clearTimer: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer) };

/** One page: what it was sent, and how it calls. */
interface Page {
  readonly received: ServerMessage[];
  readonly call: (channel: string, payload: unknown) => Promise<unknown>;
  readonly leave: () => void;
}

interface World {
  readonly root: string;
  readonly home: string;
  readonly uploads: string;
  readonly project: string;
  readonly commands: string[];
  readonly page: () => Page;
}

function world(context: TestContext, remote: 'server' | 'window' = 'server'): World {
  const root = longTemporaryFolder('webstudio-page-host-');
  const home = path.join(root, 'home');
  const uploads = path.join(root, 'uploads');
  const project = path.join(home, 'work', 'site');
  fs.mkdirSync(path.join(project, 'src', 'pages'), { recursive: true });
  fs.mkdirSync(path.join(home, 'Desktop'));
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(project, 'package.json'), '{}');
  fs.writeFileSync(path.join(project, 'src', 'pages', 'index.astro'), '<h1>Home</h1>\n');
  const channels = createPageChannels({
    toPage: (text) => text,
    toServer: (text) => text,
    beforeSend: () => undefined,
    onBootSave: () => undefined,
    onFirstFrame: () => undefined,
    onPagesChanged: () => undefined,
  });
  const asks = createPageAsks(() => channels.askedPage());
  const preferences = createPreferenceStore(CLOCK, () => path.join(root, 'data'));
  const commands: string[] = [];
  const handle = createIpcRegistrar(channels);
  registerPageHostHandlers(
    {
      ipcMain: { handle },
      sendToOthers: channels.sendToOthers,
      assertInProject: (file) => {
        assert.ok(file.startsWith(project), 'outside the project');
        return file;
      },
    },
    {
      remote:
        remote === 'window'
          ? undefined
          : {
              asks,
              uploadsRoot: uploads,
              run: async (command) => {
                commands.push(command);
                return command === 'quit';
              },
              copy: async (text) => text === 'for the system',
            },
      paths: { userData: () => path.join(root, 'data'), home: () => home, documents: () => path.join(home, 'Documents') },
      recentProjects: () => [project],
      preferences,
    },
  );
  // A handler that asks the person, as a service's picker does.
  channels.handle('test:pick', async () => {
    await new Promise((resolve) => setImmediate(resolve));
    return asks.pick({ title: 'Choose', choose: 'file', filters: [] });
  });
  channels.handle('test:copy', () => asks.copy('a trail'));
  context.onTestFinished(() => {
    preferences.flush();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, home, uploads, project, commands, page: () => connect(channels) };
}

function connect(channels: ReturnType<typeof createPageChannels>): Page {
  const received: ServerMessage[] = [];
  let listeners: WebSocketListeners | undefined = undefined;
  let nextId = 0;
  const connection: WebSocketConnection = {
    send: (data) => received.push(parseServerMessage(decodeWire(data))),
    close: () => undefined,
    listen: (given) => {
      listeners = given;
    },
  };
  channels.connect(connection);
  const say = (message: ClientMessage): void => {
    assert.ok(listeners !== undefined);
    listeners.onMessage(encodeWire(message));
  };
  return {
    received,
    call: async (channel, payload) => {
      const id = nextId;
      nextId += 1;
      say({ kind: 'invoke', id, channel, payload });
      const answer = await waitFor({
        what: `${channel} is answered`,
        read: () => received.find((message) => message.kind === 'result' && message.id === id),
        until: (message) => message !== undefined,
      });
      assert.ok(answer?.kind === 'result');
      if (!answer.ok) {
        throw answer.error;
      }
      return answer.value;
    },
    leave: () => listeners?.onClose(),
  };
}

/** The question a page was put, once it has arrived. */
async function questionOf(page: Page): Promise<{ readonly id: string; readonly kind: string }> {
  const event = await waitFor({
    what: 'the page is asked',
    read: () => page.received.find((message) => message.kind === 'event' && message.channel === 'host:ask'),
    until: (message) => message !== undefined,
  });
  assert.ok(event?.kind === 'event');
  const question: unknown = event.payload;
  assert.ok(typeof question === 'object' && question !== null);
  return { id: String(Reflect.get(question, 'id')), kind: String(Reflect.get(question, 'kind')) };
}

test('a folder of very many entries is listed a page at a time, every entry once, folders first', async (context) => {
  const { home, page } = world(context);
  const many = path.join(home, 'many');
  fs.mkdirSync(many);
  const count = 1_300;
  for (let index = 0; index < count; index += 1) {
    fs.writeFileSync(path.join(many, `file ${String(index)}.txt`), '');
  }
  fs.mkdirSync(path.join(many, 'z-folder'));
  fs.writeFileSync(path.join(many, '.hidden'), '');
  const tab = page();
  const names: string[] = [];
  let cursor: string | undefined = undefined;
  let pages = 0;
  do {
    const reply: unknown = await tab.call('folders:list', {
      folder: many,
      show: 'everything',
      hidden: 'left-out',
      ...(cursor === undefined ? {} : { cursor }),
    });
    assert.ok(typeof reply === 'object' && reply !== null && Reflect.get(reply, 'ok') === true);
    const value: unknown = Reflect.get(reply, 'value');
    assert.ok(typeof value === 'object' && value !== null);
    assert.equal(Reflect.get(value, 'entryCount'), count + 1);
    const entries: unknown = Reflect.get(value, 'entries');
    assert.ok(Array.isArray(entries));
    names.push(...entries.map((entry: unknown) => String(Reflect.get(Object(entry), 'name'))));
    const next: unknown = Reflect.get(value, 'cursor');
    cursor = typeof next === 'string' ? next : undefined;
    pages += 1;
  } while (cursor !== undefined);
  assert.ok(pages > 1, 'it came in pages');
  assert.equal(names[0], 'z-folder');
  assert.equal(new Set(names).size, count + 1);
  assert.ok(!names.includes('.hidden'));
});

test('a folder is made where the person is, and a name that is no name is refused', async (context) => {
  const { home, page } = world(context);
  const tab = page();
  assert.deepEqual(await tab.call('folders:create', { parent: home, name: 'New site' }), { ok: true, value: path.join(home, 'New site') });
  assert.ok(fs.statSync(path.join(home, 'New site')).isDirectory());
  assert.deepEqual(await tab.call('folders:create', { parent: home, name: 'New site' }), { ok: false, reason: 'exists' });
  for (const name of ['', '  ', '..', 'a/b', 'a\\b']) {
    assert.deepEqual(await tab.call('folders:create', { parent: home, name }), { ok: false, reason: 'bad-name' }, JSON.stringify(name));
  }
  assert.deepEqual(await tab.call('folders:create', { parent: path.join(home, 'gone'), name: 'a' }), { ok: false, reason: 'missing' });
});

test('a dropped folder is found on the disk by its name and all that is directly in it, and by nothing less', async (context) => {
  const { home, project, page } = world(context);
  const tab = page();
  const seen = {
    name: 'site',
    entries: [
      { name: 'src', kind: 'folder' },
      { name: 'package.json', kind: 'file' },
    ],
  } as const;
  assert.deepEqual(await tab.call('folders:find', seen), { ok: true, value: project });
  assert.deepEqual(await tab.call('folders:find', { ...seen, entries: seen.entries.slice(0, 1) }), { ok: true, value: undefined }, 'one entry short');
  assert.deepEqual(await tab.call('folders:find', { name: 'site', entries: [{ name: 'src', kind: 'file' }, seen.entries[1]] }), { ok: true, value: undefined });
  assert.deepEqual(await tab.call('folders:find', { name: '../work/site', entries: seen.entries }), { ok: true, value: undefined }, 'a name is one name');
  fs.mkdirSync(path.join(home, 'Desktop', 'landing'));
  fs.writeFileSync(path.join(home, 'Desktop', 'landing', 'index.html'), '');
  assert.deepEqual(await tab.call('folders:find', { name: 'landing', entries: [{ name: 'index.html', kind: 'file' }] }), {
    ok: true,
    value: path.join(home, 'Desktop', 'landing'),
  });
});

test('an uploaded folder goes where the person chose, never over another, and only an upload is ever moved or removed', async (context) => {
  const { home, uploads, project, page } = world(context);
  const tab = page();
  const uploaded = path.join(uploads, 'ab12', 'shop');
  fs.mkdirSync(path.join(uploaded, 'src'), { recursive: true });
  fs.writeFileSync(path.join(uploaded, 'src', 'a.astro'), 'a');
  assert.deepEqual(await tab.call('folders:keep', { uploaded, parent: path.join(home, 'work') }), { ok: true, value: path.join(home, 'work', 'shop') });
  assert.equal(fs.readFileSync(path.join(home, 'work', 'shop', 'src', 'a.astro'), 'utf8'), 'a');
  fs.mkdirSync(uploaded, { recursive: true });
  assert.deepEqual(await tab.call('folders:keep', { uploaded, parent: path.join(home, 'work') }), { ok: false, reason: 'exists' });
  assert.deepEqual(await tab.call('folders:keep', { uploaded: project, parent: home }), { ok: false, reason: 'unavailable' });
  await tab.call('folders:release', { uploaded: [uploaded, project, path.join(uploads, '..', 'home'), uploads] });
  assert.ok(!fs.existsSync(path.join(uploads, 'ab12')), 'the upload is gone');
  assert.ok(fs.existsSync(path.join(project, 'package.json')), 'the project is not');
  assert.ok(fs.existsSync(uploads), 'nor is the folder uploads are kept in');
});

test('a dropped copy of a project file is recognised by its name and bytes', async (context) => {
  const { uploads, project, page } = world(context);
  const tab = page();
  const copy = path.join(uploads, 'cd34', 'index.astro');
  fs.mkdirSync(path.dirname(copy));
  fs.writeFileSync(copy, '<h1>Home</h1>\n');
  assert.deepEqual(await tab.call('folders:projectFile', { projectPath: project, uploaded: copy }), { ok: true, value: 'src/pages/index.astro' });
  fs.writeFileSync(copy, '<h1>Else</h1>\n');
  assert.deepEqual(await tab.call('folders:projectFile', { projectPath: project, uploaded: copy }), { ok: true, value: undefined });
});

test('a question goes to the page whose call needed it, and a page that goes away answers it as closed', async (context) => {
  const { page } = world(context);
  const first = page();
  const second = page();
  const picked = first.call('test:pick', undefined);
  // The other page speaks meanwhile, so "heard from last" is not the page that asked.
  await second.call('folders:places', undefined);
  const question = await questionOf(first);
  assert.equal(question.kind, 'pick');
  assert.ok(!second.received.some((message) => message.kind === 'event'));
  assert.deepEqual(await second.call('host:answer', { id: 'another', answer: { kind: 'dismissed' } }), { taken: false });
  assert.deepEqual(await first.call('host:answer', { id: question.id, answer: { kind: 'paths', paths: ['/a/b.png'] } }), { taken: true });
  assert.deepEqual(await picked, { kind: 'paths', paths: ['/a/b.png'] });

  const third = page();
  const copied = third.call('test:copy', undefined);
  copied.catch(() => undefined);
  await questionOf(third);
  third.leave();
  // The answer has nobody to go to; the service's own wait has ended, which a second question to a page still here shows.
  assert.deepEqual(await second.call('host:answer', { id: 'gone', answer: { kind: 'copied' } }), { taken: false });
});

test('a window command is carried out by what is around the server, or said not to be', async (context) => {
  const { commands, page } = world(context);
  const tab = page();
  assert.deepEqual(await tab.call('host:command', { command: 'quit' }), { done: true });
  assert.deepEqual(await tab.call('host:command', { command: 'minimize' }), { done: false });
  assert.deepEqual(await tab.call('host:copy', { text: 'for the system' }), { done: true });
  assert.deepEqual(await tab.call('host:copy', { text: 'other' }), { done: false });
  assert.deepEqual(commands, ['quit', 'minimize']);
});

test('a preference is kept through a restart and told to every page but the one that set it', async (context) => {
  const { root, page } = world(context);
  const first = page();
  const second = page();
  const changes = [{ key: 'webstudio.settings.tab', value: 'apps' }];
  await first.call('preferences:keep', { changes });
  assert.deepEqual(
    second.received.filter((message) => message.kind === 'event'),
    [{ kind: 'event', channel: 'preferences:changed', payload: { changes } }],
  );
  assert.ok(!first.received.some((message) => message.kind === 'event'));
  await assert.rejects(first.call('preferences:keep', { changes: [{ key: 'someone.elses', value: 'x' }] }), /preference the app keeps/);
  const file = path.join(root, 'data', 'preferences.json');
  await waitFor({ what: 'the preferences are written', read: () => fs.existsSync(file), until: (exists) => exists });
  const later = createPreferenceStore(CLOCK, () => path.join(root, 'data'));
  assert.deepEqual([...later.all()], [['webstudio.settings.tab', 'apps']]);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  // Damaged by something else: set aside, and the app starts with its defaults.
  fs.writeFileSync(file, '{ not json');
  assert.equal(createPreferenceStore(CLOCK, () => path.join(root, 'data')).all().size, 0);
  assert.equal(fs.readFileSync(`${file}.damaged`, 'utf8'), '{ not json');
});

test('under Electron, whose window does all of this itself, the page is told there is no folder browser', async (context) => {
  const { home, page } = world(context, 'window');
  const tab = page();
  assert.deepEqual(await tab.call('folders:list', { folder: home, show: 'folders', hidden: 'left-out' }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await tab.call('folders:create', { parent: home, name: 'x' }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(await tab.call('host:copy', { text: 'for the system' }), { done: false });
  assert.deepEqual(await tab.call('host:command', { command: 'quit' }), { done: false });
});
