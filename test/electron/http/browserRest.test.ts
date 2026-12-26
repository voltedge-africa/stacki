// Goal: the editor rests by being replaced, and loses nothing (openspec resource-budget): edits, a rest and a return
// leave undo and redo doing to the file and the canvas what they would have done; the page, selection, panels and
// breakpoint are where they were; what a new page could not restore keeps the editor awake; and a second launch while
// resting opens its project.
// Method: launchWebstudio (test/helpers/webstudio.ts) signed in as the desktop shell's window, whose host has no fresh page
// process, so the page goes to its resting page itself, on two small sites with a real Astro. The idle time is turned,
// not waited for (test/helpers/idleClock.ts). The resting page is left by moving the pointer over it, as a person
// does. Edits are the Navigator's Duplicate key, which writes the page; every wait polls the state it is about.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import {
  editorPage,
  EDITOR_VIEWPORT,
  HEADLINE_SELECTED,
  makeSite,
  PROJECT_OPEN,
  selectOnCanvas,
  SELECTED_ROWS,
  type EditorPage,
} from '../../helpers/editorInBrowser.ts';
import { CLOCK, PAST_IDLE_MS } from '../../helpers/idleClock.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio, type Webstudio } from '../../helpers/webstudio.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const COMMAND = process.platform === 'darwin' ? ({ meta: true } as const) : ({ ctrl: true } as const);
const RESTING = `location.pathname === '/rest'`;
/** The pressed controls: the breakpoint's button, the panels' tabs and the rail's panel. */
const ARRANGED = `[...document.querySelectorAll('button[aria-pressed="true"], [role="tab"][aria-selected="true"]')].filter((button) => button.getClientRects().length > 0).map((button) => button.getAttribute('aria-label') ?? button.textContent.trim())`;
const HELD = `document.documentElement.dataset.restHeld`;
const UNCOVERED = `location.pathname === '/' && document.querySelector('[data-rest-cover]') === null`;
const RETURNED = `location.pathname === '/' && document.querySelector('[data-rest-cover]') === null && ${PROJECT_OPEN}`;

/** Turns the page's clock past its idle time until it has gone: a late event of the site can wake it once more. */
async function rest(editor: EditorPage): Promise<void> {
  try {
    await editor.until('the editor rests', `${RESTING} || (window.suiteAdvance(${String(PAST_IDLE_MS)}), false)`);
  } catch (error: unknown) {
    assert.fail(`${String(error)}; held by: ${String(await editor.page.evaluate(HELD))}`);
  }
}

/** `returned` says what shows the editor is back, for a left panel other than the Navigator. */
async function wake(editor: EditorPage, returned: string = RETURNED): Promise<void> {
  // Two places: one move alone is what a pointer lying still over the window sends as the page loads.
  for (const x of [700, 720]) {
    await editor.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 400 });
  }
  await editor.until('the editor is back and restored', returned);
}

async function headlinesOnCanvas(webstudio: Webstudio, count: number): Promise<void> {
  const canvas = await webstudio.frame();
  await canvas.waitUntil(`the canvas shows ${String(count)} headlines`, `document.querySelectorAll('h1').length === ${String(count)}`, { pollCountMax: 1200 });
}

test('a rested editor comes back where it was, with its undo history', async (context) => {
  const root = longTemporaryFolder('webstudio-rest-');
  const site = makeSite(root);
  // Its one heading tells it apart from the first project's page.
  const other = makeSite(root, { folder: 'other', page: '<html lang="en"><head><title>Other</title></head><body><h1>Other project</h1></body></html>\n' });
  fs.writeFileSync(path.join(site, 'notes.txt'), 'A note.\n');
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const written = (count: number) =>
    waitFor({
      what: `the file holds ${String(count)} headlines`,
      read: () => fs.readFileSync(file, 'utf8'),
      until: (source) => source.split('class="headline"').length - 1 === count,
      pollCountMax: 400,
    });
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    runAtStart: CLOCK,
    client: 'shell',
  });
  const editor = editorPage(webstudio.page);
  const { page } = webstudio;
  await editor.until('the project is open', PROJECT_OPEN);
  await headlinesOnCanvas(webstudio, 1);

  // Two edits.
  await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);
  await page.press({ key: 'd', ...COMMAND });
  await written(2);
  await page.press({ key: 'd', ...COMMAND });
  await written(3);
  await headlinesOnCanvas(webstudio, 3);
  // Picked again: where the selection goes after two duplicates is the editor's own rule, and not what this is about.
  await selectOnCanvas(webstudio, '.lede', `${SELECTED_ROWS}.includes('.lede')`);
  const selected = await page.evaluate(`JSON.stringify(${SELECTED_ROWS})`);

  // What a person arranged: a breakpoint and the right panel's tab.
  await page.evaluate('(document.activeElement?.blur?.(), true)');
  const first = await page.evaluate(`JSON.stringify(${ARRANGED})`);
  await page.press({ key: '3', code: 'Digit3' });
  await editor.until('another breakpoint is picked', `JSON.stringify(${ARRANGED}) !== ${JSON.stringify(first)}`);
  await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Settings').click()`);
  const arranged = await page.evaluate(`JSON.stringify(${ARRANGED})`);

  await rest(editor);
  const kept = webstudio.services.rest.peek(String(await page.evaluate(`new URLSearchParams(location.search).get('id')`)));
  assert.deepEqual([kept?.view.rightTab, kept?.view.device !== 'desktop', kept?.history.past.length], ['settings', true, 2], 'the record says where it stood');
  assert.equal(await page.evaluate(`document.querySelectorAll('.structure-node').length`), 0, 'the resting page holds no editor');
  await wake(editor);
  await editor.until('the selection is where it was', `JSON.stringify(${SELECTED_ROWS}) === ${JSON.stringify(selected)}`);
  await editor
    .until('the panels and breakpoint are as they were', `JSON.stringify(${ARRANGED}) === ${JSON.stringify(arranged)}`)
    .catch(async () => assert.equal(await page.evaluate(`JSON.stringify(${ARRANGED})`), arranged));
  await headlinesOnCanvas(webstudio, 3);

  // Undo twice, redo once: the file and the canvas do what they would have done.
  await page.press({ key: 'z', ...COMMAND });
  await written(2);
  await page.press({ key: 'z', ...COMMAND });
  await written(1);
  await headlinesOnCanvas(webstudio, 1);
  await page.press({ key: 'Z', code: 'KeyZ', shift: true, ...COMMAND });
  await written(2);
  await headlinesOnCanvas(webstudio, 2);

  // A step recorded as a command, not as page writes: a file renamed in the Files panel crosses the rest as data.
  const [notes, renamed] = [path.join(site, 'notes.txt'), path.join(site, 'renamed.txt')];
  const there = (wanted: string, gone: string) =>
    waitFor({
      what: `${path.basename(wanted)} is the file's name`,
      read: () => fs.existsSync(wanted) && !fs.existsSync(gone),
      until: (held) => held,
      pollCountMax: 400,
    });
  await page.evaluate(`(document.querySelector('[data-rail-id="files"]').click(), true)`);
  await editor.until('the file is listed', `document.querySelector('.files-row[data-path="notes.txt"]') !== null`);
  await page.evaluate(`(document.querySelector('.files-row[data-path="notes.txt"]').click(), true)`);
  await page.press({ key: 'F2', code: 'F2' });
  await editor.until('the name is being typed', `document.activeElement?.classList.contains('files-name-input') === true`);
  // The stem is selected for the typing, so the extension stays.
  await editor.send('Input.insertText', { text: 'renamed' });
  await page.press({ key: 'Enter', code: 'Enter' });
  await there(renamed, notes);
  await page.evaluate(`(document.querySelector('[data-rail-id="navigator"]').click(), document.activeElement?.blur?.(), true)`);
  // The file watcher's late word of the rename can wake the page at once, so the record is read while it rests.
  let step: string | undefined;
  await waitFor({
    what: 'a resting page whose record holds the rename',
    read: async () => {
      await rest(editor);
      const id = String(await page.evaluate(`new URLSearchParams(location.search).get('id')`));
      step = webstudio.services.rest.peek(id)?.history.past.at(-1)?.kind;
      return step;
    },
    until: (kind) => kind !== undefined,
    pollCountMax: 20,
  });
  assert.equal(step, 'command', 'the rename is in the record as data');
  await wake(editor);
  await page.press({ key: 'z', ...COMMAND });
  await there(notes, renamed);
  await page.press({ key: 'Z', code: 'KeyZ', shift: true, ...COMMAND });
  await there(renamed, notes);

  // Panels stay where they were: the file open in the Files editor with its cursor, typed text holding until it is saved,
  // and the view open in the project settings.
  const cursor = `(window.getSelection()?.anchorOffset ?? -1)`;
  const inEditor = `document.activeElement?.closest('[data-rest-kept="files.editor"]') !== null`;
  await page.evaluate(`(document.querySelector('[data-rail-id="files"]').click(), true)`);
  await editor.until('the renamed file is listed', `document.querySelector('.files-row[data-path="renamed.txt"]') !== null`);
  await page.evaluate(`(document.querySelector('.files-row[data-path="renamed.txt"]').click(), true)`);
  await editor.until('the file is in the editor', `document.querySelector('[data-rest-kept="files.editor"] .cm-content')?.textContent === 'A note.'`);
  await page.evaluate(`(document.querySelector('[data-rest-kept="files.editor"] .cm-content').focus(), true)`);
  await page.press({ key: 'End', code: 'End' });
  await page.press({ key: 'ArrowLeft', code: 'ArrowLeft' });
  await editor.until('the cursor is before the stop', `${cursor} === 6`);
  await rest(editor);
  await wake(editor, UNCOVERED);
  await editor.until('the file is open with its cursor', `${inEditor} && ${cursor} === 6`).catch(async (error: unknown) => {
    assert.fail(
      `${String(error)} ${String(await page.evaluate(`JSON.stringify([${cursor}, document.activeElement?.className, document.querySelector('[data-rest-kept]')?.textContent, document.querySelector('[data-rail-id="files"]')?.getAttribute('aria-pressed'), [...document.querySelectorAll('.files-row')].map((row) => row.dataset.path + ':' + row.className)])`))}`,
    );
  });
  await editor.send('Input.insertText', { text: 's' });
  await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
  await editor.until('unsaved text holds it', `${HELD} === 'saving'`);
  await page.press({ key: 's', ...COMMAND });
  await waitFor({ what: 'the file is saved', read: () => fs.readFileSync(renamed, 'utf8'), until: (text) => text === 'A notes.\n', pollCountMax: 400 });
  await rest(editor);
  await wake(editor, UNCOVERED);
  // The undo history of the editor itself crossed the rest.
  await editor.until('the editor is back', inEditor);
  await page.press({ key: 'z', ...COMMAND });
  await editor.until('the typing is undone', `document.querySelector('[data-rest-kept="files.editor"] .cm-content').textContent === 'A note.'`);
  await page.press({ key: 's', ...COMMAND });
  await waitFor({ what: 'the file is saved again', read: () => fs.readFileSync(renamed, 'utf8'), until: (text) => text === 'A note.\n', pollCountMax: 400 });
  await page.evaluate(`(document.querySelector('[data-rail-id="navigator"]').click(), document.activeElement?.blur?.(), true)`);

  const inView = `document.querySelector('.settings-detail') !== null`;
  await page.evaluate(`(document.querySelector('[data-rail-id="projectSettings"]').click(), true)`);
  await editor.until('the settings are listed', `document.querySelector('.settings-link') !== null`);
  await page.evaluate(`(document.querySelector('.settings-link').click(), document.activeElement?.blur?.(), true)`);
  await editor.until('a settings view is open', inView);
  await rest(editor);
  await wake(editor, UNCOVERED);
  await editor.until('the same settings view is open', inView);
  await page.evaluate(`(document.querySelector('[data-rail-id="navigator"]').click(), document.activeElement?.blur?.(), true)`);

  // An open terminal: the shell runs on, and what it prints while the page rests is there on return.
  if (process.platform !== 'win32') {
    const go = path.join(root, 'go');
    const done = path.join(root, 'done');
    const rows = `[...document.querySelectorAll('.term-dock.on .xterm-rows > div')].map((row) => row.textContent.trimEnd())`;
    await page.evaluate(`(window.suiteTyped = '', window.avb.onTerminalData((given) => { window.suiteTyped += given.data; }), true)`);
    await page.evaluate(`(document.querySelector('.titlebar button[aria-label*="erminal"]').click(), true)`);
    await editor.until('the shell has printed its prompt', `window.suiteTyped !== ''`);
    // The shell may throw away what is typed as it starts, so the line is typed until it shows.
    await page.evaluate(`(document.querySelector('.term-host .xterm-helper-textarea').focus(), true)`);
    await editor.send('Input.insertText', { text: `until [ -e '${go}' ]; do sleep 0.1; done; echo slept-$((40+2)); : > '${done}'` });
    await page.press({ key: 'Enter', code: 'Enter' });
    await page.evaluate('(document.activeElement?.blur?.(), true)');
    await rest(editor);
    fs.writeFileSync(go, '');
    await waitFor({ what: 'the shell to finish', read: () => fs.existsSync(done), until: (there) => there, pollCountMax: 600 });
    await wake(editor);
    await editor.until('the output is on the returned terminal', `${rows}.includes('slept-42')`);
    await page.evaluate(`(document.querySelector('.titlebar button[aria-label*="erminal"]').click(), true)`);
  }

  // Each thing a new page could not bring back holds it awake, and it rests once that is gone.
  // The breakpoint and tab stay as picked: nothing below depends on them.
  const holds: readonly (readonly [string, string])[] = [
    ['<div role="dialog">.</div>', 'overlay'],
    ['<div role="menu">.</div>', 'overlay'],
    ['<input type="search" value="typed">', 'search'],
    ['<div class="panel-search"><input value="typed"></div>', 'search'],
    ['<iframe src="about:blank"></iframe>', 'frame'],
    ['<div class="cm-editor cm-focused">.</div>', 'code-editor'],
  ];
  for (const [markup, reason] of holds) {
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="suite-hold">${markup}</div>')`);
    await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
    await editor.until(`${reason} holds it`, `${HELD} === '${reason}'`).catch(async (error: unknown) => {
      assert.fail(`${String(error)}; held by: ${String(await page.evaluate(`JSON.stringify([${HELD}, location.pathname])`))}`);
    });
    await page.evaluate(`document.getElementById('suite-hold').remove()`);
    await rest(editor);
    await wake(editor);
  }

  // A second launch names another project while the editor rests.
  webstudio.services.receiveFolder(other);
  webstudio.services.rest.wake();
  await waitFor({
    what: 'the other project is on the canvas',
    // The window starts over for another project, so the frame may be gone between two looks.
    read: () =>
      webstudio
        .frame()
        .then((canvas) => canvas.evaluate(`document.querySelector('h1')?.textContent`))
        .catch(() => undefined),
    until: (heading) => heading === 'Other project',
    pollCountMax: 1200,
  });

  await webstudio.close();
});

test('a running app is loaded again after the editor rests', async (context) => {
  const root = longTemporaryFolder('webstudio-rest-app-');
  const site = makeSite(root);
  fs.cpSync(path.resolve('test/fixtures/apps/api-tour'), path.join(site, '.webstudio', 'apps', 'api-tour'), { recursive: true });
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    runAtStart: CLOCK,
    client: 'shell',
  });
  const editor = editorPage(webstudio.page);
  const { page } = webstudio;
  const running = `document.querySelector('iframe.apps-frame') !== null`;
  await editor.until('the project is open', PROJECT_OPEN);
  await page.evaluate(
    `([...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith('Apps')).click(), true)`,
  );
  await editor.until('the app is listed', `document.querySelector('.apps-row-select') !== null`);
  await page.evaluate(`(document.querySelector('.apps-row-select').click(), true)`);
  await editor.until('the app runs', running);
  await page.evaluate('(document.activeElement?.blur?.(), true)');
  await rest(editor);
  await wake(editor, UNCOVERED);
  await editor.until('the app runs again', running);
});
