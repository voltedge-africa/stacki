// Goal: the event registry holds every channel the server pushes on, and each channel's parser accepts the
// payload the server really sends on it and refuses another channel's. `send` is typed against the registry, so
// this is where a payload's shape and its parser are held together at run time.
// Methodology: one representative payload per channel, as the send sites build it (electron/, by channel), parsed
// through the registry; shapes that must be refused; and the menu family against its list of names.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { IPC_EVENTS, MENU_EVENT_NAMES, isIpcEventChannel, isMenuEventName, parseIpcEvent, type IpcEventChannel } from '#dist/shared/ipc/ipcEvents.js';

const chat = `c${'a'.repeat(24)}`;

/** What the server sends on each channel that is not a signal: one real shape each. */
const SENT: Readonly<Partial<Record<IpcEventChannel, readonly unknown[]>>> = {
  'ai:agentStatus': [
    { projectPath: '/site', availability: { agent: 'claude', state: 'sign-in' } },
    { projectPath: '/site', availability: { agent: 'codex', state: 'ready', adapterVersion: undefined, running: false }, options: [] },
  ],
  'ai:events': [{ projectPath: '/site', chat, events: [], chars: 0 }],
  'ai:mcpAuthState': [{ projectPath: '/site', entry: { agent: 'claude', name: 'docs', state: 'connected' }, notice: undefined }],
  'ai:setupState': [{ agent: 'claude', step: 'missing' }],
  'apps:authChanged': [{ id: 'my-app' }],
  'apps:foldersChanged': [{ folders: ['my-app'] }],
  'apps:shareProgress': [{ id: 'my-app', step: 'commit-files' }],
  'apps:storageChanged': [{ appId: 'my-app', scope: 'project', keys: ['pins/home'], writer: undefined }],
  'create:log': ['added 312 packages\n'],
  'deepLink:message': [{ kind: 'notice', notice: { kind: 'queued' } }],
  'deps:state': [{ projectPath: '/site', state: { kind: 'installing', manager: 'npm', need: 'missing' } }],
  'dev:exit': [
    { code: 1, log: 'astro: command not found' },
    { code: undefined, log: '' },
  ],
  'dev:log': ['astro  v5 ready in 312 ms\n'],
  'dev:preview-failed': ['http://127.0.0.1:4321/about/'],
  'dev:projectChange': [{ kind: 'trigger', triggers: ['astro-config'], atMs: 1_700_000_000_000 }, { kind: 'install', state: 'begun' }, { kind: 'activity' }],
  'dev:restart': [{ kind: 'begun' }, { kind: 'done', url: 'http://127.0.0.1:4321' }, { kind: 'done', url: undefined }],
  'dictation:progress': [{ id: 'base', receivedBytes: 10, totalBytes: 100 }],
  'emdash:installLog': ['Installing…\n'],
  'files:changed': [{ directories: [] }],
  'fs:changed': [{ files: ['/site/src/pages/index.astro'] }, { files: [], astroChanges: [{ kind: 'added', file: 'src/pages/new.astro' }] }],
  'host:ask': [
    { kind: 'pick', id: 'q1', title: 'Open an Astro project', choose: 'folder', filters: [] },
    { kind: 'pick', id: 'q2', title: 'Add fonts', startAt: '/site', choose: 'files', filters: [{ name: 'Fonts', extensions: ['woff2'] }] },
    { kind: 'notice', id: 'q3', tone: 'warning', title: 'Not saved', message: 'It was not saved.', buttons: ['OK'] },
    { kind: 'copy', id: 'q4', text: 'src/pages/index.astro:4' },
    { kind: 'withdrawn', id: 'q1' },
  ],
  'instructions:changed': [{ files: ['AGENTS.md'] }, { files: [] }],
  'page:maybe-changed': [{ external: true }],
  'preferences:changed': [{ changes: [{ key: 'webstudio.settings.tab', value: 'apps' }, { key: 'webstudio.rail.order' }] }],
  progress: [{ message: 'Installing dependencies' }, { message: undefined }],
  'project:folderOpened': [
    { kind: 'astro', projectPath: '/site' },
    { kind: 'rejected', reason: 'missing' },
  ],
  'studio:progress': [{ projectPath: '/site', requestId: 'r1', stage: 'files', output: '' }],
  'terminal:data': [{ id: 't1', data: '\u001b[1mok\u001b[0m', at: 10 }],
  'terminal:exit': [{ id: 't1', exitCode: 0 }],
  'terminal:process': [{ id: 't1', name: 'node' }],
  'terminal:title': [{ id: 't1', title: 'vim' }],
  'update:state': [{ state: { kind: 'ready', version: '1.4.35' }, reveal: true }],
  'menu:sound': [true, false],
};

const SIGNALS: readonly IpcEventChannel[] = [
  'apps:personChanged',
  'assets:changed',
  'cms:changed',
  'css:changed',
  'files:closeRequested',
  ...MENU_EVENT_NAMES.filter((name) => name !== 'sound').map((name) => `menu:${name}` as const),
];

test('every channel is either a signal or has a payload the server sends, and nothing else is in the registry', () => {
  const covered = [...Object.keys(SENT), ...SIGNALS].sort();
  assert.deepEqual(covered, Object.keys(IPC_EVENTS).sort());
  assert.equal(new Set(covered).size, covered.length);
});

test('each channel parses what the server sends on it', () => {
  for (const channel of Object.keys(SENT)) {
    assert.ok(isIpcEventChannel(channel));
    for (const payload of SENT[channel] ?? []) {
      assert.doesNotThrow(() => parseIpcEvent(channel, payload), `${channel} ${JSON.stringify(payload)}`);
    }
  }
});

test('a parsed payload keeps the fields the renderer reads', () => {
  assert.deepEqual(parseIpcEvent('terminal:data', { id: 't1', data: 'x', at: 1, extra: 1 }), { id: 't1', data: 'x', at: 1 });
  assert.deepEqual(parseIpcEvent('dev:exit', { code: undefined, log: 'gone' }), { code: undefined, log: 'gone' });
  assert.deepEqual(parseIpcEvent('progress', { message: undefined }), { message: undefined });
  assert.deepEqual(parseIpcEvent('fs:changed', { files: ['/a'] }), { files: ['/a'] });
  assert.deepEqual(parseIpcEvent('fs:changed', { files: [], astroChanges: [{ kind: 'removed', file: 'src/pages/a.astro' }] }), {
    files: [],
    astroChanges: [{ kind: 'removed', file: 'src/pages/a.astro' }],
  });
  assert.equal(parseIpcEvent('menu:sound', true), true);
});

test('a signal carries nothing: whatever arrives is dropped', () => {
  for (const channel of SIGNALS) {
    assert.equal(parseIpcEvent(channel, {}), undefined);
    assert.equal(parseIpcEvent(channel, undefined), undefined);
    assert.equal(parseIpcEvent(channel, { files: ['ignored'] }), undefined);
  }
});

test('a payload of the wrong shape is refused', () => {
  assert.throws(() => parseIpcEvent('terminal:data', { id: 't1' }));
  assert.throws(() => parseIpcEvent('terminal:exit', { id: 't1', exitCode: 'zero' }));
  assert.throws(() => parseIpcEvent('dev:exit', { code: 1.5, log: '' }));
  assert.throws(() => parseIpcEvent('dev:exit', { code: 1 }));
  assert.throws(() => parseIpcEvent('dev:log', { text: 'not a string' }));
  assert.throws(() => parseIpcEvent('page:maybe-changed', {}));
  assert.throws(() => parseIpcEvent('fs:changed', { files: 'index.astro' }));
  assert.throws(() => parseIpcEvent('instructions:changed', {}));
  assert.throws(() => parseIpcEvent('apps:authChanged', { id: '' }));
  assert.throws(() => parseIpcEvent('menu:sound', 'on'));
  assert.throws(() => parseIpcEvent('dev:preview-failed', 'https://example.com/'));
});

test('the menu family is its list of names, and no other name is a menu command', () => {
  for (const name of MENU_EVENT_NAMES) {
    assert.ok(isMenuEventName(name));
    assert.ok(isIpcEventChannel(`menu:${name}`));
  }
  assert.equal(isMenuEventName('quit'), false);
  assert.equal(isIpcEventChannel('menu:quit'), false);
  assert.equal(isIpcEventChannel('toString'), false, 'an inherited property is not a channel');
  assert.equal(isIpcEventChannel('boot:read'), false);
});
