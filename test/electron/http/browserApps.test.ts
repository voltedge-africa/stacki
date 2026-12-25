// Goal: a Stacki app works in a browser's tab as it does in the desktop app: its panel opens, draws with the UI kit,
// and every group of the Apps API answers, `canvas.snapshot` with a picture included.
// Method: launchStacki, which is the server in this process and this computer's Chromium, with test/fixtures/apps/api-tour in the project. The app is
// opened from the Apps panel. The page asks it by message to make one call at a time, through the SDK an author uses,
// and reads what came back; what a call should have done is then looked for in the editor or on disk. `net.fetch` is
// asked for a host that can never answer (`.invalid`), so nothing leaves the computer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN, type EditorPage } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchStacki } from '../../helpers/stacki.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const APP_FRAME = `document.querySelector('iframe[title="API tour"]')`;

interface Answer {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly code?: string;
  readonly message?: string;
}

function isAnswer(value: unknown): value is Answer {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'ok') === 'boolean';
}

/** One field of an answer's value. */
function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
}

/** Has the app call `method`, and answers what the app was told. */
async function called({ page }: EditorPage, method: string, params: Readonly<Record<string, unknown>> = {}): Promise<Answer> {
  const answer: unknown = await page.evaluate(`new Promise((resolve) => {
    const id = crypto.randomUUID();
    const hear = (event) => {
      if (event.data?.suiteAnswer?.id === id) {
        window.removeEventListener('message', hear);
        resolve(event.data.suiteAnswer);
      }
    };
    window.addEventListener('message', hear);
    ${APP_FRAME}.contentWindow.postMessage({ suiteCall: { id, method: ${JSON.stringify(method)}, params: ${JSON.stringify(params)} } }, '*');
  })`);
  assert.ok(isAnswer(answer), `${method}: ${JSON.stringify(answer)}`);
  return answer;
}

/** The same, for a call that has to succeed. */
async function value(editor: EditorPage, method: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
  const answer = await called(editor, method, params);
  assert.ok(answer.ok, `${method}: ${answer.code ?? ''} ${answer.message ?? ''}`);
  return answer.value;
}

test('an app opens in a tab, draws with the UI kit, and every API group answers', async (context) => {
  const root = longTemporaryFolder('stacki-apps-tab-');
  const site = makeSite(root);
  fs.cpSync(path.resolve('test/fixtures/apps/api-tour'), path.join(site, '.stacki', 'apps', 'api-tour'), { recursive: true });
  const stacki = await launchStacki(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(stacki.page);
  const { page, until } = editor;
  await until('the project is open', PROJECT_OPEN);
  // What the app says before anything was asked of it.
  await page.evaluate(
    `(window.suiteReady = false, window.addEventListener('message', (event) => { window.suiteReady ||= event.data?.suiteAnswer?.id === 'ready'; }), true)`,
  );
  await page.evaluate(
    `([...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Apps')).click(), true)`,
  );
  await until('the app is listed', `document.querySelector('.apps-row-select') !== null`);
  await page.evaluate(`(document.querySelector('.apps-row-select').click(), true)`);
  await until('the app is open', `${APP_FRAME} !== null`);
  await until('the app has run', `window.suiteReady`);

  // It is drawn with Stacki's own controls and tokens.
  // The kit's elements draw after the document has loaded, so they are looked at until they have.
  const kit = await waitFor({
    what: 'the kit is drawn',
    read: () => value(editor, 'suite.kit'),
    until: (drawn) => field(drawn, 'switched') === true && field(drawn, 'buttonFill') === 'rgb(0, 153, 255)',
  });
  assert.equal(field(kit, 'panelToken'), '#111111', JSON.stringify(kit));
  assert.equal(field(kit, 'dropdown'), true, JSON.stringify(kit));

  await answersAboutItself(editor);
  await answersAboutTheCanvas(editor, site);
  await answersAboutFiles(editor, site);
  await answersAboutTheEditor(editor);
  await isInTheScreenshot(editor, site);
  await stacki.close();
});

async function answersAboutItself(editor: EditorPage): Promise<void> {
  assert.equal(field(await value(editor, 'app.info'), 'id'), 'api-tour');
  assert.deepEqual(await value(editor, 'settings.get'), {});
  assert.equal(typeof (await value(editor, 'role.get')), 'object');
  assert.equal(typeof (await value(editor, 'person.get')), 'object');
  assert.ok(Array.isArray(await value(editor, 'people.list')));
  assert.deepEqual(await value(editor, 'auth.status'), []);
  assert.deepEqual(await value(editor, 'app.badge', { count: 3 }), { applied: true });
  // The app reads its own files, which its frame's opaque origin asks for as another origin does.
  assert.match(String(await value(editor, 'suite.file', { path: 'stacki-app.json' })), /"id": "api-tour"/);
}

async function answersAboutTheCanvas(editor: EditorPage, site: string): Promise<void> {
  assert.equal(field(await value(editor, 'canvas.getViewport'), 'device'), 'desktop');
  await value(editor, 'canvas.setDevice', { device: 'tablet' });
  await waitFor({
    what: 'the canvas is a tablet',
    read: async () => field(await value(editor, 'canvas.getViewport'), 'device'),
    until: (device) => device === 'tablet',
  });

  const page = await value(editor, 'page.get');
  assert.equal(field(page, 'path'), 'src/pages/index.astro');
  assert.deepEqual(await value(editor, 'page.list'), [{ path: 'src/pages/index.astro', route: '/' }]);
  const nodeId = idOfElement(field(page, 'nodes'), 'h1');

  assert.deepEqual(await value(editor, 'selection.set', { nodeId }), { applied: true });
  assert.deepEqual(await value(editor, 'selection.get'), { nodeId });
  const heard = await waitFor({
    what: 'the app hears the selection',
    read: async () => JSON.stringify(await value(editor, 'suite.heard')),
    until: (events) => events.includes(`{"name":"selection.change","data":{"nodeId":"${nodeId}"}}`),
  });
  assert.match(heard, /"name":"canvas\.change"/);
  assert.equal(field(await value(editor, 'node.get', { nodeId }), 'name'), 'h1');
  // The canvas has just become a tablet; it answers for an element once it has drawn it again.
  await waitFor({
    what: 'the heading is measured',
    read: async () => field(await value(editor, 'node.measure', { nodeId }), 'rects'),
    until: (rects) => Array.isArray(rects) && rects.length === 1,
  });
  assert.deepEqual(await value(editor, 'canvas.scrollTo', { nodeId }), { applied: true });
  assert.deepEqual(await value(editor, 'canvas.highlight', { nodeId }), { applied: true });
  assert.deepEqual(await value(editor, 'canvas.capture', { on: true }), { applied: true });
  assert.deepEqual(await value(editor, 'canvas.capture', { on: false }), { applied: true });

  const snapshot = await value(editor, 'canvas.snapshot', { nodeId, widthMax: 240 });
  assert.equal(field(snapshot, 'applied'), true, JSON.stringify(snapshot));
  const size: unknown = await editor.page.evaluate(`(async () => {
    const image = new Image();
    image.src = ${JSON.stringify(String(field(snapshot, 'url')))};
    await image.decode();
    return image.naturalWidth;
  })()`);
  assert.equal(size, 240);

  assert.deepEqual(
    await value(editor, 'overlay.set', {
      items: [{ kind: 'box', id: 'box', anchor: { nodeId }, color: '#ff0066', label: 'Drawn by the app' }],
    }),
    { applied: true },
  );
  await editor.until('the overlay is on the canvas', `document.body.textContent.includes('Drawn by the app')`);
  assert.deepEqual(await value(editor, 'overlay.clear'), { applied: true });

  // An edit is the editor's own: in the file, and one undo step.
  const source = (): string => fs.readFileSync(path.join(site, 'src', 'pages', 'index.astro'), 'utf8');
  assert.deepEqual(await value(editor, 'node.addClass', { nodeId, className: 'toured' }), { applied: true });
  await waitFor({ what: 'the class is in the file', read: source, until: (text) => text.includes('headline toured') });
  assert.deepEqual(await value(editor, 'history.undo'), { applied: true });
  await waitFor({ what: 'the class is gone again', read: source, until: (text) => !text.includes('toured') });
}

async function answersAboutFiles(editor: EditorPage, site: string): Promise<void> {
  assert.deepEqual(await value(editor, 'storage.set', { key: 'pins/home', value: 'one', scope: 'project' }), { applied: true });
  assert.deepEqual(await value(editor, 'storage.get', { key: 'pins/home', scope: 'project' }), { value: 'one' });
  assert.deepEqual(await value(editor, 'storage.set', { key: 'mine', value: 'two', scope: 'local' }), { applied: true });
  assert.deepEqual(await value(editor, 'storage.keys', { scope: 'local' }), { keys: ['mine'] });

  assert.equal(field(await value(editor, 'files.write', { path: 'src/notes.txt', content: 'kept' }), 'applied'), true);
  assert.equal(field(await value(editor, 'files.read', { path: 'src/notes.txt' }), 'content'), 'kept');
  assert.equal(field(await value(editor, 'files.move', { from: 'src/notes.txt', to: 'src/moved.txt' }), 'applied'), true);
  assert.equal(fs.readFileSync(path.join(site, 'src', 'moved.txt'), 'utf8'), 'kept');
  assert.equal(field(await value(editor, 'files.delete', { path: 'src/moved.txt' }), 'applied'), true);
  assert.ok(!fs.existsSync(path.join(site, 'src', 'moved.txt')));

  // A declared host is asked for and does not answer; one that is not declared is never asked for.
  const unreachable = await called(editor, 'net.fetch', { url: 'https://service.invalid/one' });
  assert.match(unreachable.message ?? '', /^service\.invalid did not answer/);
  const undeclared = await called(editor, 'net.fetch', { url: 'https://elsewhere.invalid/' });
  assert.match(undeclared.message ?? '', /not declared/);
}

async function answersAboutTheEditor(editor: EditorPage): Promise<void> {
  assert.deepEqual(await value(editor, 'clipboard.write', { text: 'copied by an app' }), { applied: true });
  const shortcut = 'Mod+Alt+Shift+7';
  assert.deepEqual(await value(editor, 'commands.register', { commands: [{ id: 'tour', title: 'Tour', shortcut }] }), { commands: ['tour'] });
  assert.deepEqual(await value(editor, 'commands.trigger', { shortcut }), { ran: true });
  await waitFor({
    what: 'the app hears its command',
    read: async () => JSON.stringify(await value(editor, 'suite.heard')),
    until: (events) => events.includes('"name":"command.run"'),
  });
  assert.deepEqual(await value(editor, 'shortcuts.claim', { shortcuts: ['Mod+K'] }), { shortcuts: ['Mod+K'] });
  assert.equal(field(await value(editor, 'ui.theme'), 'theme'), 'dark');
  assert.deepEqual(await value(editor, 'ui.notify', { message: 'Hello from the app' }), { applied: true });
  await editor.until('the note is shown', `document.body.textContent.includes('Hello from the app')`);
  const frameId = field(await value(editor, 'ui.openFrame', { page: 'index.html', width: 300, height: 200 }), 'frameId');
  await editor.until('a second frame of the app is open', `document.querySelectorAll('iframe[src*="api-tour"]').length === 2`);
  assert.equal(field(await value(editor, 'ui.closeFrame', { frameId }), 'applied'), true);
  assert.equal(field(await value(editor, 'panels.get'), 'left'), 'apps');
}

/** The app's blue button is in the picture the composer attaches: the frame drew itself (preload/appFrameScript.ts). */
async function isInTheScreenshot({ page }: EditorPage, site: string): Promise<void> {
  const blue: unknown = await page.evaluate(`(async () => {
    const box = ${APP_FRAME}.getBoundingClientRect();
    const rect = { x: Math.ceil(box.left), y: Math.ceil(box.top), width: Math.floor(box.width) - 1, height: Math.floor(box.height) - 1 };
    const answer = await window.avb.aiScreenshot({ projectPath: ${JSON.stringify(site)}, rect });
    if (!answer.ok) { throw new Error(JSON.stringify(answer)); }
    const image = new Image();
    image.src = 'data:' + answer.value.mimeType + ';base64,' + answer.value.data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let at = 0; at < data.length; at += 4) {
      count += data[at] < 30 && Math.abs(data[at + 1] - 153) < 20 && data[at + 2] > 235 ? 1 : 0;
    }
    return count;
  })()`);
  assert.ok(Number(blue) > 500, `the app's button is in the screenshot: ${String(blue)} of its pixels`);
}

/** The id of the first element called `name`, breadth first. */
function idOfElement(nodes: unknown, name: string): string {
  const waiting = listOf(nodes);
  for (let node = waiting.shift(); node !== undefined; node = waiting.shift()) {
    if (field(node, 'name') === name) {
      return String(field(node, 'id'));
    }
    waiting.push(...listOf(field(node, 'children')));
  }
  return assert.fail(`the page has no ${name}`);
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value.map((entry: unknown) => entry) : [];
}
