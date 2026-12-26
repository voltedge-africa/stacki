// Goal: what the desktop app does through a native window works in a browser's tab: a project is opened with the
// in-app folder browser; a file and a whole folder dropped from the computer land in the project, a picture among its
// assets, and a file dropped on the terminal is a path its shell can read; a dropped project
// folder opens where it lies; the menu bar runs its commands and the address bar shows the site's own address; copying
// the selection reaches the browser's clipboard; a preference is there after a relaunch on another port; and a lost
// server is said on screen, and gone from it when the server is back for this page.
// Method: launchWebstudio, and for the relaunch the built server as processes of its own, with this computer's Chromium. Files are dropped as the browser delivers
// a real drop, from paths on disk (DevTools' Input.dispatchDragEvent), so the page meets what a person's drop gives
// it. What reached the project is read from disk. Every wait polls the state it is about.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import {
  CANVAS,
  editorPage,
  EDITOR_VIEWPORT,
  HEADLINE_SELECTED,
  makeSite,
  PROJECT_OPEN,
  selectOnCanvas,
  type EditorPage,
} from '../../helpers/editorInBrowser.ts';
import { openBrowserPage } from '../../helpers/browserPage.ts';
import { startServeProcess } from '../../helpers/serveProcess.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor, waitForSteady } from '../../helpers/waitFor.mts';

const PRIMARY = { ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin' };

/** Presses a key where the focus is. */
function press(key: string, held: Readonly<Record<string, boolean>> = {}): string {
  return `(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, bubbles: true, cancelable: true, ...held })}))`;
}

/** Drops `files` (paths on this computer) on the element `selector` finds, as a person's drop from the file manager. */
async function dropOn({ page, send }: EditorPage, selector: string, files: readonly string[]): Promise<void> {
  const at: unknown = await page.evaluate(
    `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
  );
  assert.ok(typeof at === 'object' && at !== null);
  const data = { items: [], files: [...files], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await send('Input.dispatchDragEvent', { type, ...at, data });
  }
}

/** Has the browser fail the first request for each of the interface's files from now on; answers how many it has failed. */
async function failFirstRequests({ page, send }: EditorPage): Promise<() => number> {
  const seen = new Set<string>();
  page.raw.protocol.onEvent(({ method, parameters }) => {
    if (method !== 'Fetch.requestPaused') {
      return;
    }
    const { requestId, request } = parameters;
    const address = String(typeof request === 'object' && request !== null ? Reflect.get(request, 'url') : '');
    const first = !seen.has(address);
    seen.add(address);
    void send(first ? 'Fetch.failRequest' : 'Fetch.continueRequest', { requestId, ...(first ? { errorReason: 'ConnectionAborted' } : {}) });
  });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/assets/*' }] });
  return () => seen.size;
}

/** The files the server holds for the pages, one folder each. */
function copies(uploads: string): readonly string[] {
  return fs.readdirSync(uploads);
}

function railButton(name: string): string {
  return `[...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)}))`;
}

/** Opens the menu named `menu` in the menu bar and chooses `item`. */
async function chooseInMenu({ page, until }: EditorPage, menu: string, item: string): Promise<void> {
  const named = `[...document.querySelectorAll('.menu-bar button')].find((button) => button.textContent === ${JSON.stringify(menu)})`;
  await until('the menu bar is drawn', `${named} !== undefined`);
  await page.evaluate(`(${named}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })), true)`);
  const row = `[...document.querySelectorAll('.menu-surface [role="menuitem"]')].find((each) => each.textContent.trim() === ${JSON.stringify(item)})`;
  await until(`${item} is in the menu`, `${row} !== undefined`);
  await page.evaluate(`(${row}.click(), true)`);
}

test('a project is opened with the folder browser, by keys alone, and the site’s own address is shown', async (context) => {
  const root = longTemporaryFolder('webstudio-parity-open-');
  const site = makeSite(root);
  // Beside the site, so many folders that the list is drawn a window at a time and arrives in pages.
  const many = path.join(root, 'many');
  for (let index = 0; index < 1_200; index += 1) {
    fs.mkdirSync(path.join(many, `folder ${String(index)}`), { recursive: true });
  }
  const webstudio = await launchWebstudio(context, { userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT, questions: 'page' });
  const editor = editorPage(webstudio.page);
  const { page, until, text } = editor;
  await chooseInMenu(editor, 'File', 'Open Project…');
  await until('the folder browser lists a folder', `document.querySelectorAll('.folder-browser-row').length > 0`);
  // A typed path: `/` starts one.
  const typed = async (folder: string): Promise<void> => {
    await page.evaluate(press('/'));
    await until('the path is typed into a field', `document.querySelector('.folder-browser-path') !== null`);
    await page.evaluate(`(() => {
      const field = document.querySelector('.folder-browser-path');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(folder)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
      return ${press('Enter')};
    })()`);
    await until(`${folder} is listed`, `document.querySelector('.folder-browser-list').getAttribute('aria-label') === ${JSON.stringify(folder)}`);
  };
  await typed(many);
  const rows = Number(await page.evaluate(`document.querySelectorAll('.folder-browser-row').length`));
  assert.ok(rows < 60, `${String(rows)} rows are drawn of 1200`);
  await page.evaluate(`(() => { const list = document.querySelector('.folder-browser-list'); list.scrollTop = list.scrollHeight; return true; })()`);
  await until('the last folder is reached', `[...document.querySelectorAll('.folder-browser-row')].some((row) => row.textContent.includes('folder 1199'))`);

  await typed(root);
  // Typing a name finds it, and the button takes it.
  await page.evaluate(`(document.querySelector('.folder-browser-list').focus(), ${press('s')}, ${press('i')})`);
  await until('the site is chosen', `document.querySelector('.folder-browser-chosen').textContent === ${JSON.stringify(site)}`);
  // Every file the project's interface is made of fails once, as all that wait do when the computer's network changes.
  const failed = await failFirstRequests(editor);
  await page.evaluate(`(document.querySelector('.folder-browser-footer button.primary').click(), true)`);
  await until('the project opens', PROJECT_OPEN);
  assert.ok(failed() > 10, `${String(failed())} files failed once`);

  // The canvas frames the proxy; the address bar shows the dev server.
  const framed = new URL(await text('the canvas has an address', `${CANVAS}?.src ?? ''`));
  await until(
    'the bar shows another address than the frame’s',
    `(document.querySelector('.url')?.value ?? '').startsWith('http') && !document.querySelector('.url').value.startsWith(${JSON.stringify(framed.origin)})`,
  );
  const shown = await text('the address bar has the site’s address', `document.querySelector('.url').value`);
  assert.equal((await fetch(shown)).status, 200, 'and it answers there');
  await webstudio.close();
});

test('files and folders dropped on the page land in the project, and a dropped project folder opens where it lies', async (context) => {
  const root = longTemporaryFolder('webstudio-parity-drop-');
  const site = makeSite(root);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(outside, 'kit', 'icons', 'empty'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'kit', 'readme.txt'), 'kit');
  fs.writeFileSync(path.join(outside, 'kit', 'icons', 'a b.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(outside, 'notes.txt'), 'notes from outside');
  fs.writeFileSync(path.join(outside, 'photo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  // More bytes than any one message: the file is streamed.
  fs.writeFileSync(path.join(outside, 'large.bin'), Buffer.alloc(24 * 1024 * 1024, 7));
  fs.mkdirSync(path.join(site, 'public'));
  fs.writeFileSync(path.join(site, 'public', 'here.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  const shop = makeSite(root, { folder: 'shop' });
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  const { page, until, send } = editor;
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(`(${railButton('Files')}.click(), true)`);
  await until('the file tree is shown', `document.querySelector('.files-tree') !== null`);
  await dropOn(editor, '.files-tree', [path.join(outside, 'kit'), path.join(outside, 'notes.txt'), path.join(outside, 'large.bin')]);
  const landed = (name: string): string => path.join(site, name);
  await waitFor({
    what: 'the dropped file is in the project',
    read: () => fs.existsSync(landed('large.bin')) && fs.statSync(landed('large.bin')).size,
    until: (size) => size === 24 * 1024 * 1024,
    pollCountMax: 600,
  });
  assert.equal(fs.readFileSync(landed('notes.txt'), 'utf8'), 'notes from outside');
  assert.equal(fs.readFileSync(landed('kit/readme.txt'), 'utf8'), 'kit');
  assert.ok(fs.existsSync(landed('kit/icons/a b.svg')));
  assert.ok(fs.statSync(landed('kit/icons/empty')).isDirectory());
  // The server's own copies are let go once they have been read.
  const uploads = webstudio.server.uploadsRoot;
  await waitFor({
    what: 'no copy is left',
    read: () => copies(uploads).length,
    until: (count) => count === 0,
  });

  // The Assets panel takes a picture into the project's assets.
  await page.evaluate(`(${railButton('Assets')}.click(), true)`);
  const publicFolder = `[...document.querySelectorAll('.asset-folder')].find((row) => row.textContent.trim() === 'public')`;
  await until('the public folder is listed', `(${publicFolder}?.setAttribute('data-suite', 'public'), ${publicFolder} !== undefined)`);
  await dropOn(editor, '[data-suite="public"]', [path.join(outside, 'photo.svg')]);
  await waitFor({
    what: 'the dropped picture is an asset',
    read: () => fs.existsSync(landed('public/photo.svg')),
    until: (there) => there,
  });

  // The terminal is given a path it can read: the shell copies the file from it.
  await page.evaluate(`(window.suiteTyped = '', window.avb.onTerminalData((given) => { window.suiteTyped += given.data; }), true)`);
  await page.evaluate(`(document.querySelector('.titlebar button[aria-label*="erminal"]').click(), true)`);
  await until('the terminal is open', `document.querySelector('.term-host .xterm') !== null`);
  await page.evaluate(`(document.querySelector('.term-host .xterm-helper-textarea').focus(), true)`);
  // What is typed before the shell has its prompt may be thrown away as it starts.
  await waitForSteady({
    what: 'the prompt is there',
    read: () => page.evaluate('window.suiteTyped'),
    until: (typed) => typed !== '',
    steadyPollCount: 20,
    pollCountMax: 1_200,
  });
  await page.evaluate(`(window.suiteTyped = '', true)`);
  await send('Input.insertText', { text: 'cp ' });
  await until('the command is typed at the prompt', `window.suiteTyped.includes('cp')`);
  await dropOn(editor, '.term-host', [path.join(outside, 'notes.txt')]);
  await waitFor({ what: 'the terminal’s copy is on the server', read: () => copies(uploads).length, until: (count) => count === 1 });
  await until('the path is typed at the prompt', `window.suiteTyped.replaceAll(/[\\r\\n]/g, '').includes('notes.txt')`);
  await send('Input.insertText', { text: ' from-terminal.txt' });
  await until('the whole command is typed', `window.suiteTyped.replaceAll(/[\\r\\n]/g, '').includes('from-terminal.txt')`);
  for (const type of ['rawKeyDown', 'char', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  }
  await waitFor({ what: 'the shell copied it', read: () => fs.existsSync(landed('from-terminal.txt')), until: (there) => there });
  assert.equal(fs.readFileSync(landed('from-terminal.txt'), 'utf8'), 'notes from outside');

  // A project folder dropped on the window opens where it is: found beside the open project by what is in it.
  await dropOn(editor, '.titlebar', [shop]);
  await until('the dropped project is the one that is open', `window.webstudioBoot?.seed?.pendingProject === ${JSON.stringify(shop)}`);
  await until('and its page is shown', PROJECT_OPEN);
  assert.equal(fs.readdirSync(root).includes('uploads'), false, 'nothing was copied to open it');
  await webstudio.close();
});

test('a preference outlives a relaunch on another port, and the page says when its server is gone', async (context) => {
  const root = longTemporaryFolder('webstudio-parity-keep-');
  const site = makeSite(root);
  // Servers of their own processes: one is killed, and the other is a relaunch.
  const first = await startServeProcess(context, { root, project: site });
  const visit = await openBrowserPage(context, { viewport: EDITOR_VIEWPORT });
  const { page, until } = editorPage(visit.page);
  await page.load(first.url.href);
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(`(localStorage.setItem('webstudio.panel.width.left', '333'), localStorage.setItem('someone.elses', 'x'), true)`);
  const file = path.join(root, 'data', 'preferences.json');
  await waitFor({
    what: 'the preference is on disk',
    read: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''),
    until: (kept) => kept.includes('"333"'),
  });
  assert.ok(!fs.readFileSync(file, 'utf8').includes('someone.elses'));

  first.child.kill('SIGKILL');
  await until('the lost connection is said', `document.querySelector('.connection-notice[role="alert"]') !== null`);
  assert.ok(Number(await page.evaluate(`document.querySelectorAll('.connection-notice button').length`)) === 1, 'with a way to try again');
  // Its server was killed under it: whatever it still asked for, a panel's code included, could not come.
  await visit.close({ expectedErrors: [/Failed to fetch/, /Unable to preload CSS/, /lost its connection to this page/] });
  await first.exited;
  const second = await startServeProcess(context, { root, project: site });
  assert.notEqual(second.url.port, first.url.port);
  // A browser that never met this server: a second client.
  const later = await openBrowserPage(context, { viewport: EDITOR_VIEWPORT });
  const relaunched = editorPage(later.page);
  await later.page.load(second.url.href);
  await relaunched.until('the project is open', PROJECT_OPEN);
  assert.equal(await later.page.evaluate(`localStorage.getItem('webstudio.panel.width.left')`), '333');
  assert.equal(await later.page.evaluate(`document.querySelector('.panel.left').style.width`), '333px', 'the panel is as wide as it was left');
  await later.close();
});

test('Copy Selection puts the selection’s place on the browser’s clipboard, by menu and by key', async (context) => {
  const root = longTemporaryFolder('webstudio-parity-copy-');
  const site = makeSite(root);
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT, questions: 'page' });
  const editor = editorPage(webstudio.page);
  const { page, until, send } = editor;
  await send('Browser.grantPermissions', { origin: webstudio.server.url.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(
    () => undefined,
  );
  await until('the project is open', PROJECT_OPEN);
  const canvas = await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);
  // The clipboard of a headless browser is its own; what the page wrote is what matters.
  await page.evaluate(
    `(() => { window.suiteCopied = []; const write = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = (text) => { window.suiteCopied.push(text); return write(text).catch(() => undefined); }; return true; })()`,
  );
  await chooseInMenu(editor, 'Edit', 'Copy Selection');
  await until('the trail is copied', `window.suiteCopied.length === 1`);
  assert.match(String(await page.evaluate('window.suiteCopied[0]')), /src\/pages\/index\.astro:\d+/);
  await canvas.evaluate(
    `(document.body.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key: 'C', shiftKey: true, ...PRIMARY, bubbles: true, cancelable: true, composed: true })})), true)`,
  );
  await until('and copied again by its key, pressed on the canvas', `window.suiteCopied.length === 2`);
  await webstudio.close();
});

test('a tab asks before it closes while the Files editor holds text that is not saved', async (context) => {
  const root = longTemporaryFolder('webstudio-parity-close-');
  const site = makeSite(root);
  fs.writeFileSync(path.join(site, 'notes.txt'), 'kept');
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const { page, until, send } = editorPage(webstudio.page);
  // The browser shows its question exactly when the event it offers the page is cancelled.
  const asks = `(() => { const leaving = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(leaving); return leaving.defaultPrevented; })()`;
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(`(${railButton('Files')}.click(), true)`);
  const row = `document.querySelector('.files-row[data-path="notes.txt"]')`;
  await until('the file is listed', `${row} !== null`);
  await page.evaluate(`(${row}.click(), true)`);
  await until('its text is shown', `document.querySelector('.cm-content')?.textContent === 'kept'`);
  assert.equal(await page.evaluate(asks), false, 'nothing is unsaved yet');
  await page.evaluate(`(document.querySelector('.cm-content').focus(), true)`);
  await send('Input.insertText', { text: 'typed ' });
  await until('the tab holds the close', asks);
  assert.equal(fs.readFileSync(path.join(site, 'notes.txt'), 'utf8'), 'kept', 'the text is still only in the editor');
  await webstudio.close();
});
