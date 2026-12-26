// Goal: an undo pressed while the save it undoes is still on its way ends where it started, on disk, in the Navigator and
// on the canvas. A reorder is the hard case: the canvas moves before the write, and the undo brings the file back to
// what the canvas was last rendered from.
// Method: launchWebstudio, a Navigator drag made of the browser's drag events, and ⌘/Ctrl+Z sent together with the
// drop, so it arrives before the write has been answered; then the same with the canvas's own fetch of the saved
// page held until the undo is on disk, which is the order a slow render gives. The canvas is read well inside the
// time after which it gives up on an unconfirmed move by itself, which would hide the fault.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, SELECTED_ROWS, selectOnCanvas, type EditorPage } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const PAGE = `<main>
  <h1 class="headline">Walking skeleton</h1>
  <p class="lede">The first paragraph of the fixture.</p>
</main>
`;

const PRIMARY = process.platform === 'darwin' ? 4 : 2;

/** Polls, 50 ms apart, that a confirmed canvas needs: far less than the frame's own 20 s hold (frameMove.ts). */
const CANVAS_POLLS_MAX = 160;

const DROP_FIRST = `document.querySelector('.nav-gap[data-drop-index="0"][data-drop-parent="n0"]')`;

/** Picks up the selected paragraph's row and holds it over the gap above the heading's, as a drag does. */
async function dragLedeFirst({ page }: EditorPage): Promise<void> {
  // The Navigator's drag is the browser's own, which DevTools' mouse does not start: the same events, made here.
  await page.evaluate(
    `(() => { window.suiteDrag = new DataTransfer(); document.querySelector('.structure-node.selected').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.suiteDrag })); return true; })()`,
  );
  await page.evaluate(dragOnGap('dragover'));
}

async function release({ page }: EditorPage): Promise<void> {
  await page.evaluate(dragOnGap('drop'));
}

function dragOnGap(type: 'dragover' | 'drop'): string {
  return `(() => { const gap = ${DROP_FIRST}; const box = gap.getBoundingClientRect(); gap.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: window.suiteDrag, clientX: box.left + 20, clientY: box.top + box.height / 2 })); return true; })()`;
}

async function pressUndo({ send }: EditorPage): Promise<void> {
  const key = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: PRIMARY };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

test('an undo pressed while a reorder is being saved leaves disk, Navigator and canvas as they were', async (context) => {
  const root = longTemporaryFolder('webstudio-undo-saving-');
  const site = makeSite(root, { page: PAGE });
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const fileOrder = (): string => (fs.readFileSync(file, 'utf8').match(/<(h1|p)\b/g) ?? []).join('');
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  const { page } = editor;
  const canvas = await selectOnCanvas(webstudio, '.lede', `${SELECTED_ROWS}.includes('.lede')`);

  await dragLedeFirst(editor);
  await Promise.all([release(editor), pressUndo(editor)]);

  await page.waitUntil(
    'the Navigator lists the heading first again',
    `(() => { const labels = [...document.querySelectorAll('.structure-node .label')].map((label) => label.textContent.trim()); return labels.indexOf('.headline') < labels.indexOf('.lede'); })()`,
    { pollCountMax: CANVAS_POLLS_MAX },
  );
  await waitFor({ what: 'the file has the heading first', read: fileOrder, until: (order) => order === '<h1<p', pollCountMax: CANVAS_POLLS_MAX });
  await canvas.waitUntil('the canvas shows the heading first', `document.querySelector('main > :first-child')?.className.includes('headline') === true`, {
    pollCountMax: CANVAS_POLLS_MAX,
  });
  await webstudio.close();
});

test('an undo pressed before the canvas has the saved page does not leave the reorder on the canvas', async (context) => {
  const root = longTemporaryFolder('webstudio-undo-render-');
  const site = makeSite(root, { page: PAGE });
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const fileOrder = (): string => (fs.readFileSync(file, 'utf8').match(/<(h1|p)\b/g) ?? []).join('');
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  const canvas = await selectOnCanvas(webstudio, '.lede', `${SELECTED_ROWS}.includes('.lede')`);
  // Every fetch of the page the canvas makes waits to be let go.
  await canvas.evaluate(
    `(() => { const real = window.fetch.bind(window); window.suiteHeld = []; window.suiteLetGo = () => { window.fetch = real; for (const go of window.suiteHeld.splice(0)) { go(); } }; window.fetch = (...given) => new Promise((resolve, reject) => window.suiteHeld.push(() => real(...given).then(resolve, reject))); return true; })()`,
  );
  await dragLedeFirst(editor);
  await release(editor);
  await waitFor({ what: 'the reorder is in the file', read: fileOrder, until: (order) => order === '<p<h1', pollCountMax: CANVAS_POLLS_MAX });
  await canvas.waitUntil('the canvas asks for the saved page', `window.suiteHeld.length > 0`, { pollCountMax: CANVAS_POLLS_MAX });
  await pressUndo(editor);
  await waitFor({ what: 'the file has the heading first again', read: fileOrder, until: (order) => order === '<h1<p', pollCountMax: CANVAS_POLLS_MAX });
  await canvas.evaluate(`(window.suiteLetGo(), true)`);
  await canvas.waitUntil('the canvas shows the heading first', `document.querySelector('main > :first-child')?.className.includes('headline') === true`, {
    pollCountMax: CANVAS_POLLS_MAX,
  });
  await webstudio.close();
});
