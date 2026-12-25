// Goal: the editor rests by being replaced, and loses nothing (openspec resource-budget): edits, a rest and a return
// leave undo and redo doing to the file and the canvas what they would have done; the page, selection, panels and
// breakpoint are where they were; what a new page could not restore keeps the editor awake; and a second launch while
// resting opens its project.
// Method: launchStacki (test/helpers/stacki.ts) signed in as the desktop shell's window, whose host has no fresh page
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
import { launchStacki, type Stacki } from '../../helpers/stacki.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const COMMAND = process.platform === 'darwin' ? ({ meta: true } as const) : ({ ctrl: true } as const);
const RESTING = `location.pathname === '/rest'`;
/** The pressed controls: the breakpoint's button, the panels' tabs and the rail's panel. */
const ARRANGED = `[...document.querySelectorAll('button[aria-pressed="true"], [role="tab"][aria-selected="true"]')].filter((button) => button.getClientRects().length > 0).map((button) => button.getAttribute('aria-label') ?? button.textContent.trim())`;
const HELD = `document.documentElement.dataset.restHeld`;
const RETURNED = `location.pathname === '/' && document.querySelector('[data-rest-cover]') === null && ${PROJECT_OPEN}`;

/** Turns the page's clock past its idle time until it has gone: a late event of the site can wake it once more. */
async function rest(editor: EditorPage): Promise<void> {
  try {
    await editor.until('the editor rests', `${RESTING} || (window.suiteAdvance(${String(PAST_IDLE_MS)}), false)`);
  } catch (error: unknown) {
    assert.fail(`${String(error)}; held by: ${String(await editor.page.evaluate(HELD))}`);
  }
}

async function wake(editor: EditorPage): Promise<void> {
  // Two places: one move alone is what a pointer lying still over the window sends as the page loads.
  for (const x of [700, 720]) {
    await editor.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 400 });
  }
  await editor.until('the editor is back and restored', RETURNED);
}

async function headlinesOnCanvas(stacki: Stacki, count: number): Promise<void> {
  const canvas = await stacki.frame();
  await canvas.waitUntil(`the canvas shows ${String(count)} headlines`, `document.querySelectorAll('h1').length === ${String(count)}`, { pollCountMax: 1200 });
}

test('a rested editor comes back where it was, with its undo history', async (context) => {
  const root = longTemporaryFolder('stacki-rest-');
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
  const stacki = await launchStacki(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    runAtStart: CLOCK,
    client: 'shell',
  });
  const editor = editorPage(stacki.page);
  const { page } = stacki;
  await editor.until('the project is open', PROJECT_OPEN);
  await headlinesOnCanvas(stacki, 1);

  // Two edits.
  await selectOnCanvas(stacki, '.headline', HEADLINE_SELECTED);
  await page.press({ key: 'd', ...COMMAND });
  await written(2);
  await page.press({ key: 'd', ...COMMAND });
  await written(3);
  await headlinesOnCanvas(stacki, 3);
  // Picked again: where the selection goes after two duplicates is the editor's own rule, and not what this is about.
  await selectOnCanvas(stacki, '.lede', `${SELECTED_ROWS}.includes('.lede')`);
  const selected = await page.evaluate(`JSON.stringify(${SELECTED_ROWS})`);

  // What a person arranged: a breakpoint and the right panel's tab.
  await page.evaluate('(document.activeElement?.blur?.(), true)');
  const first = await page.evaluate(`JSON.stringify(${ARRANGED})`);
  await page.press({ key: '3', code: 'Digit3' });
  await editor.until('another breakpoint is picked', `JSON.stringify(${ARRANGED}) !== ${JSON.stringify(first)}`);
  await page.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Settings').click()`);
  const arranged = await page.evaluate(`JSON.stringify(${ARRANGED})`);

  await rest(editor);
  const kept = stacki.services.rest.peek(String(await page.evaluate(`new URLSearchParams(location.search).get('id')`)));
  assert.deepEqual([kept?.view.rightTab, kept?.view.device !== 'desktop', kept?.history.past.length], ['settings', true, 2], 'the record says where it stood');
  assert.equal(await page.evaluate(`document.querySelectorAll('.structure-node').length`), 0, 'the resting page holds no editor');
  await wake(editor);
  await editor.until('the selection is where it was', `JSON.stringify(${SELECTED_ROWS}) === ${JSON.stringify(selected)}`);
  await editor
    .until('the panels and breakpoint are as they were', `JSON.stringify(${ARRANGED}) === ${JSON.stringify(arranged)}`)
    .catch(async () => assert.equal(await page.evaluate(`JSON.stringify(${ARRANGED})`), arranged));
  await headlinesOnCanvas(stacki, 3);

  // Undo twice, redo once: the file and the canvas do what they would have done.
  await page.press({ key: 'z', ...COMMAND });
  await written(2);
  await page.press({ key: 'z', ...COMMAND });
  await written(1);
  await headlinesOnCanvas(stacki, 1);
  await page.press({ key: 'Z', code: 'KeyZ', shift: true, ...COMMAND });
  await written(2);
  await headlinesOnCanvas(stacki, 2);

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
  await rest(editor);
  const records = stacki.services.rest.peek(String(await page.evaluate(`new URLSearchParams(location.search).get('id')`)));
  assert.equal(records?.history.past.at(-1)?.kind, 'command', 'the rename is in the record as data');
  await wake(editor);
  await page.press({ key: 'z', ...COMMAND });
  await there(notes, renamed);
  await page.press({ key: 'Z', code: 'KeyZ', shift: true, ...COMMAND });
  await there(renamed, notes);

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
  stacki.services.receiveFolder(other);
  stacki.services.rest.wake();
  await waitFor({
    what: 'the other project is on the canvas',
    // The window starts over for another project, so the frame may be gone between two looks.
    read: () =>
      stacki
        .frame()
        .then((canvas) => canvas.evaluate(`document.querySelector('h1')?.textContent`))
        .catch(() => undefined),
    until: (heading) => heading === 'Other project',
    pollCountMax: 1200,
  });

  await stacki.close();
});
