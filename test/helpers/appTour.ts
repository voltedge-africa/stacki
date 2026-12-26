// What the suite of the Apps API does with a running editor (test/electron/http/browserApps.test.ts), held apart so the
// report that runs it in the real shell (scripts/reports/shellApps.mts) makes the same steps: it opens the fixture app
// from the Apps panel, has it call every method, and looks for what each call did in the editor or on disk.
// The hosts it asks are reserved names (`.invalid`, `.test`), so nothing leaves the computer. A suite stands in for
// `tour.fixture.test`; the real shell's server cannot be stood in for from outside, so there that host does not answer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_METHOD_NAMES } from '#dist/shared/properties/appsRpc.js';
import { PROJECT_OPEN } from './editorInBrowser.ts';
import { waitFor } from './waitFor.mts';

/** As much of a page as the steps use: the browser's in a suite, the webview's through its inspector in the report. */
export interface TourPage {
  readonly page: { readonly evaluate: (expression: string) => Promise<unknown> };
  readonly until: (what: string, expression: string) => Promise<void>;
}

/** Whether something answers for `tour.fixture.test` in the server's own process. */
export type TourHost = 'stood-in' | 'unreachable';

/** Larger than one chunk of an answer, so a streamed one is still open when its head arrives. */
const STREAMED_LENGTH = 600 * 1024;

/** What the stand-in for `tour.fixture.test` answers: a long body at `/stream`, and elsewhere what was sent to it. */
export function tourHostAnswer(url: URL, body: RequestInit['body']): Response {
  return new Response(url.pathname === '/stream' ? 'a'.repeat(STREAMED_LENGTH) : body);
}

/** The fixture app and the component it opens, put into a site before it is opened. */
export function installTourApp(site: string): void {
  fs.mkdirSync(path.join(site, 'src', 'components'), { recursive: true });
  fs.writeFileSync(path.join(site, 'src', 'components', 'Card.astro'), '<article class="card"><slot /></article>\n');
  fs.cpSync(path.resolve('test/fixtures/apps/api-tour'), path.join(site, '.webstudio', 'apps', 'api-tour'), { recursive: true });
}

/** Every method the app was asked to call, over both clients: each client's run makes them all. */
const asked = new Set<string>();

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
async function called({ page }: TourPage, method: string, params: Readonly<Record<string, unknown>> = {}): Promise<Answer> {
  asked.add(method);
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
async function value(editor: TourPage, method: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
  const answer = await called(editor, method, params);
  assert.ok(answer.ok, `${method}: ${answer.code ?? ''} ${answer.message ?? ''}`);
  return answer.value;
}

/** Opens the app and has it call every method; answers the methods of the API it was never asked for, which is none. */
export async function runAppTour(editor: TourPage, site: string, host: TourHost): Promise<readonly string[]> {
  asked.clear();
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

  // It is drawn with Webstudio's own controls and tokens.
  // The kit's elements draw after the document has loaded, so they are looked at until they have.
  const kit = await waitFor({
    what: 'the kit is drawn',
    read: () => value(editor, 'suite.kit'),
    until: (drawn) => field(drawn, 'switched') === true && field(drawn, 'buttonFill') === 'rgb(61, 127, 39)',
  });
  assert.equal(field(kit, 'panelToken'), '#141417', JSON.stringify(kit));
  assert.equal(field(kit, 'dropdown'), true, JSON.stringify(kit));

  await answersAboutItself(editor);
  await answersAboutTheCanvas(editor, site);
  await answersAboutFiles(editor, site);
  await answersAboutTheNetwork(editor, host);
  await answersAboutTheEditor(editor);
  await isInTheScreenshot(editor, site);
  await answersTheRest(editor, site);
  return APP_METHOD_NAMES.filter((method) => !asked.has(method));
}

async function answersAboutItself(editor: TourPage): Promise<void> {
  assert.equal(field(await value(editor, 'app.info'), 'id'), 'api-tour');
  assert.deepEqual(await value(editor, 'settings.get'), {});
  assert.equal(typeof (await value(editor, 'role.get')), 'object');
  assert.equal(await value(editor, 'role.can', { permission: 'tour' }), true);
  assert.equal(typeof (await value(editor, 'person.get')), 'object');
  assert.ok(Array.isArray(await value(editor, 'people.list')));
  assert.deepEqual(await value(editor, 'auth.status'), []);
  assert.deepEqual(await value(editor, 'app.badge', { count: 3 }), { applied: true });
  // The app reads its own files, which its frame's opaque origin asks for as another origin does.
  assert.match(String(await value(editor, 'suite.file', { path: 'webstudio-app.json' })), /"id": "api-tour"/);
}

async function answersAboutTheCanvas(editor: TourPage, site: string): Promise<void> {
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

async function answersAboutFiles(editor: TourPage, site: string): Promise<void> {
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
}

/** Calls to declared and undeclared hosts, and the upload and streamed answer behind a large body. */
async function answersAboutTheNetwork(editor: TourPage, host: TourHost): Promise<void> {
  // A declared host is asked for and does not answer; one that is not declared is never asked for.
  const unreachable = await called(editor, 'net.fetch', { url: 'https://service.invalid/one' });
  assert.match(unreachable.message ?? '', /^service\.invalid did not answer/);
  const undeclared = await called(editor, 'net.fetch', { url: 'https://elsewhere.invalid/' });
  assert.match(undeclared.message ?? '', /not declared/);

  const sent = Buffer.from('sent by the tour').toString('base64');
  const uploaded = async (): Promise<string> => String(field(await value(editor, 'net.upload', { chunk: sent }), 'upload'));
  // An upload still waiting for its request is dropped.
  await value(editor, 'net.cancel', { stream: await uploaded() });

  if (host === 'unreachable') {
    const posted = await called(editor, 'net.fetch', { url: 'https://tour.fixture.test/echo', method: 'POST', upload: await uploaded() });
    assert.match(posted.message ?? '', /^tour\.fixture\.test did not answer/);
    // With no answer there is no stream, so reading one is refused rather than left waiting.
    const gone = await called(editor, 'net.read', { stream: crypto.randomUUID() });
    assert.match(gone.message ?? '', /not there any more/);
    return;
  }
  const posted = await value(editor, 'net.fetch', { url: 'https://tour.fixture.test/echo', method: 'POST', upload: await uploaded() });
  assert.equal(field(posted, 'body'), 'sent by the tour');

  const streamed = async (): Promise<unknown> => value(editor, 'net.fetch', { url: 'https://tour.fixture.test/stream', reply: 'stream' });
  const head = await streamed();
  let length = Buffer.from(String(field(head, 'body')), 'base64').length;
  // Bounded by the answer itself: every read takes some of it until the last says it is done.
  for (let done = false; !done;) {
    const part = await value(editor, 'net.read', { stream: field(head, 'next') });
    length += Buffer.from(String(field(part, 'body')), 'base64').length;
    done = field(part, 'done') === true;
  }
  assert.equal(length, STREAMED_LENGTH);

  const dropped = field(await streamed(), 'next');
  await value(editor, 'net.cancel', { stream: dropped });
  const afterwards = await called(editor, 'net.read', { stream: dropped });
  assert.match(afterwards.message ?? '', /not there any more/);
}

async function answersAboutTheEditor(editor: TourPage): Promise<void> {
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

/** The app's primary button is in the picture the composer attaches: the frame drew itself (preload/appFrameScript.ts). */
async function isInTheScreenshot({ page }: TourPage, site: string): Promise<void> {
  const fill: unknown = await page.evaluate(`(async () => {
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
      count += Math.abs(data[at] - 63) < 20 && Math.abs(data[at + 1] - 122) < 20 && Math.abs(data[at + 2] - 42) < 20 ? 1 : 0;
    }
    return count;
  })()`);
  assert.ok(Number(fill) > 500, `the app's button is in the screenshot: ${String(fill)} of its pixels`);
}

/** The calls the steps above do not reach: the rest of the panels, the tree's edits, overrides and the app's folders. */
async function answersTheRest(editor: TourPage, site: string): Promise<void> {
  const source = (): string => fs.readFileSync(path.join(site, 'src', 'pages', 'index.astro'), 'utf8');
  const written = (what: string, until: (text: string) => boolean): Promise<string> => waitFor({ what, read: source, until });
  const applied = async (method: string, params: Readonly<Record<string, unknown>> = {}): Promise<void> => {
    assert.equal(field(await value(editor, method, params), 'applied'), true, method);
  };

  const subscribed = await value(editor, 'events.subscribe', { events: ['page.change'] });
  assert.ok(listOf(field(subscribed, 'events')).includes('page.change'));
  assert.ok(!listOf(field(await value(editor, 'events.unsubscribe', { events: ['page.change'] }), 'events')).includes('page.change'));

  assert.equal(typeof field(await value(editor, 'canvas.setWidth', { widthPx: 900 }), 'widthPx'), 'number');
  await applied('canvas.setOutlineMode', { mode: 'deep' });
  await applied('canvas.startInsertDrag', { kind: 'element', tag: 'p' });
  assert.equal(field(await value(editor, 'canvas.insertDrag', { phase: 'cancel' }), 'applied'), false);

  await value(editor, 'panels.open', { panel: 'navigator' });
  await waitFor({ what: 'the Navigator is open', read: async () => field(await value(editor, 'panels.get'), 'left'), until: (left) => left === 'navigator' });
  assert.equal(field(await value(editor, 'panels.openRight', { panel: 'style' }), 'right'), 'style');
  await value(editor, 'panels.close');

  await applied('page.open', { path: 'src/pages/index.astro' });
  await applied('component.open', { path: 'src/components/Card.astro' });
  await waitFor({
    what: 'the component is open',
    read: async () => field(await value(editor, 'page.get'), 'path'),
    until: (open) => open === 'src/components/Card.astro',
  });
  await applied('page.open', { path: 'src/pages/index.astro' });
  const tree = await value(editor, 'page.getTree', { path: 'src/pages/index.astro' });
  assert.equal(field(tree, 'editable'), true);
  assert.ok(Array.isArray(field(await value(editor, 'page.findByAttribute', { name: 'class' }), 'matches')));

  const nodes = async (): Promise<unknown> => field(await value(editor, 'page.get'), 'nodes');
  await waitFor({ what: 'the page is open again', read: async () => JSON.stringify(await nodes()), until: (found) => found.includes('"h1"') });
  const heading = async (): Promise<string> => idOfElement(await nodes(), 'h1');
  const key = field(await value(editor, 'node.key', { nodeId: await heading() }), 'key');
  assert.equal(field(await value(editor, 'node.find', { key }), 'nodeId'), await heading());
  await applied('node.setAttribute', { nodeId: await heading(), name: 'data-toured', value: 'yes' });
  await written('the attribute is in the file', (text) => text.includes('data-toured="yes"'));
  await applied('node.removeAttribute', { nodeId: await heading(), name: 'data-toured' });
  await written('the attribute is gone', (text) => !text.includes('data-toured'));
  await applied('node.addClass', { nodeId: await heading(), className: 'again' });
  await applied('node.removeClass', { nodeId: await heading(), className: 'again' });
  await written('the class came and went', (text) => !text.includes('again'));
  await applied('node.setStyle', { nodeId: await heading(), css: 'color: red' });
  await written('the style is in the file', (text) => text.includes('color: red'));
  await applied('node.insert', { kind: 'element', tag: 'em', position: 'inside', anchor: idOfElement(await nodes(), 'section') });
  await written('the element is in the file', (text) => text.includes('<em'));
  await applied('node.duplicate', { nodeId: await heading() });
  await written('the heading is there twice', (text) => text.split('<h1').length === 3);
  await applied('node.remove', { nodeId: await heading() });
  await written('one heading is left', (text) => text.split('<h1').length === 2);
  await applied('history.undo');
  await written('the removal is undone', (text) => text.split('<h1').length === 3);
  await applied('history.redo');
  await written('and redone', (text) => text.split('<h1').length === 2);
  await applied('history.begin', { label: 'Tour step' });
  await applied('history.end', { outcome: 'commit' });

  await applied('shortcuts.focus', { editable: true });
  await applied('shortcuts.run', { shortcut: 'escape' });
  assert.deepEqual(await value(editor, 'overrides.register', { point: 'assets.pick' }), { owner: true });
  // Nothing has asked for an asset, so there is no call to answer: the point is heard and refused, not missing.
  const resolved = await called(editor, 'overrides.resolve', { point: 'assets.pick', call: 1, result: { kind: 'cancel' } });
  assert.notEqual(resolved.code, 'unknown-method', resolved.message);
  await applied('overrides.unregister', { point: 'assets.pick' });

  await applied('overlay.set', { items: [{ kind: 'frame', id: 'own', anchor: { nodeId: await heading() }, path: 'index.html', interactive: false }] });
  // The frame item is there before its page has loaded: posted to until it takes a message.
  await waitFor({
    what: 'the overlay frame takes a message',
    read: async () => JSON.stringify(await called(editor, 'overlay.post', { itemId: 'own', data: 'hello' })),
    until: (answer) => answer.includes('"delivered":1'),
    pollCountMax: 200,
  });
  await applied('overlay.clear');

  await applied('storage.remove', { key: 'mine', scope: 'local' });
  assert.deepEqual(await value(editor, 'storage.keys', { scope: 'local' }), { keys: [] });
  await applied('files.mkdir', { path: 'src/toured' });
  assert.match(JSON.stringify(await value(editor, 'files.list', { dir: 'src' })), /src\/toured/);
  // The fixture declares no sign-in, so each is told so rather than left waiting.
  assert.match((await called(editor, 'auth.connect', { provider: 'nobody' })).message ?? '', /declares no auth provider/);
  assert.match((await called(editor, 'auth.token', { provider: 'nobody' })).message ?? '', /declares no auth provider/);
  await applied('auth.disconnect', { provider: 'nobody' });
  await applied('app.openSettings');
  await editor.until('the app’s settings are shown', `document.body.textContent.includes('Greeting')`);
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
