// Goal: an undo pressed while the save it undoes is still on its way ends where it started, on disk, in the Navigator and
// on the canvas. A reorder is the hard case: the canvas moves before the write, and the undo brings the file back to
// what the canvas was last rendered from.
// Method: launchStacki, a real Navigator drag through DevTools' Input, and ⌘/Ctrl+Z sent together with the mouse's
// release, so it arrives before the write has been answered. The canvas is read well inside the time after which it
// gives up on an unconfirmed move by itself, which would hide the fault.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, SELECTED_ROWS, selectOnCanvas, type EditorPage } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchStacki } from '../../helpers/stacki.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const PAGE = `<main>
  <h1 class="headline">Walking skeleton</h1>
  <p class="lede">The first paragraph of the fixture.</p>
</main>
`;

const PRIMARY = process.platform === 'darwin' ? 4 : 2;

/** Polls, 50 ms apart, that a confirmed canvas needs: far less than the frame's own 20 s hold (frameMove.ts). */
const CANVAS_POLLS_MAX = 160;

async function centreOf({ page }: EditorPage, element: string): Promise<{ readonly x: number; readonly y: number }> {
  const at = await page.evaluate(
    `(() => { const box = (${element}).getBoundingClientRect(); return { x: box.left + Math.min(box.width / 2, 20), y: box.top + box.height / 2 }; })()`,
  );
  if (typeof at !== 'object' || at === null || !('x' in at) || !('y' in at)) {
    throw new Error(`no box for ${element}`);
  }
  return { x: Number(at.x), y: Number(at.y) };
}

test('an undo pressed while a reorder is being saved leaves disk, Navigator and canvas as they were', async (context) => {
  const root = longTemporaryFolder('stacki-undo-saving-');
  const site = makeSite(root, { page: PAGE });
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const fileOrder = (): string => (fs.readFileSync(file, 'utf8').match(/<(h1|p)\b/g) ?? []).join('');
  const stacki = await launchStacki(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(stacki.page);
  const { page, send } = editor;
  const canvas = await selectOnCanvas(stacki, '.lede', `${SELECTED_ROWS}.includes('.lede')`);

  const from = await centreOf(editor, `document.querySelector('.structure-node.selected')`);
  const to = await centreOf(editor, `document.querySelector('.nav-gap[data-drop-index="0"][data-drop-parent="n0"]')`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 12; step += 1) {
    const at = { x: from.x + ((to.x - from.x) * step) / 12, y: from.y + ((to.y - from.y) * step) / 12 };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, button: 'left', buttons: 1 });
  }
  const key = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: PRIMARY };
  await Promise.all([
    send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1 }),
    send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key }),
    send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }),
  ]);

  await page.waitUntil(
    'the Navigator lists the heading first again',
    `(() => { const labels = [...document.querySelectorAll('.structure-node .label')].map((label) => label.textContent.trim()); return labels.indexOf('.headline') < labels.indexOf('.lede'); })()`,
    { pollCountMax: CANVAS_POLLS_MAX },
  );
  await waitFor({ what: 'the file has the heading first', read: fileOrder, until: (order) => order === '<h1<p', pollCountMax: CANVAS_POLLS_MAX });
  await canvas.waitUntil('the canvas shows the heading first', `document.querySelector('main > :first-child')?.className.includes('headline') === true`, {
    pollCountMax: CANVAS_POLLS_MAX,
  });
  await stacki.close();
});
