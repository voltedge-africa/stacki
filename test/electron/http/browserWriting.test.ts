// Goal: words are written on the canvas in a browser's tab as in the desktop app: a double click opens them, typing and
// ⌘/Ctrl+B change them once, the file holds clean markup, and undo gives back what was there. The bold key is answered
// by the frame script (shared/page/markKeys.ts), since not every browser answers it, and must not be answered twice.
// Method: launchWebstudio, which is the server in this process and this computer's Chromium, with real mouse and key events (DevTools' Input). The file on
// disk is what is asserted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { CANVAS, editorPage, EDITOR_VIEWPORT, makeSite, selectOnCanvas, SELECTED_ROWS, type EditorPage } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const PAGE = `<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture</title></head>
  <body style="margin: 0">
    <p class="lede" style="margin: 0; padding: 20px; font: 20px/30px sans-serif">The first <strong>bold</strong> words.</p>
  </body>
</html>
`;

const PRIMARY = process.platform === 'darwin' ? 4 : 2;

/** A real key with ⌘ or Ctrl held. `commands` is what the system's own key bindings would add, which DevTools does not. */
async function pressPrimary({ send }: EditorPage, letter: string, commands: readonly string[] = []): Promise<void> {
  const key = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: PRIMARY };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, commands: [...commands] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

/** The words are being edited, as the canvas's document says it. */
const EDITING = `document.querySelector('[data-avb-text-blocks]') !== null`;

async function click({ send }: EditorPage, at: { readonly x: number; readonly y: number }, times: number): Promise<void> {
  for (let count = 1; count <= times; count += 1) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: count });
    }
  }
}

test('words are typed and made bold on the canvas, saved clean, and undone', async (context) => {
  const root = longTemporaryFolder('webstudio-writing-');
  const site = makeSite(root, { page: PAGE });
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const lede = (): string => /<p class="lede"[^>]*>([\s\S]*?)<\/p>/.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? '';
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  const { page, send } = editor;
  const canvas = await selectOnCanvas(webstudio, '.lede', `${SELECTED_ROWS}.includes('.lede')`);
  const frame: unknown = await page.evaluate(`(() => { const box = ${CANVAS}.getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
  assert.ok(typeof frame === 'object' && frame !== null && 'x' in frame && 'y' in frame);
  const words = { x: Number(frame.x) + 40, y: Number(frame.y) + 35 };
  const outside = { x: Number(frame.x) + 200, y: Number(frame.y) + 400 };

  await click(editor, words, 2);
  await canvas.waitUntil('the words are being edited', EDITING);
  await pressPrimary(editor, 'a', ['selectAll']);
  await pressPrimary(editor, 'b');
  await click(editor, outside, 1);
  await waitFor({ what: 'all of it is bold in the file', read: lede, until: (text) => text === '<strong>The first bold words.</strong>' });

  await click(editor, words, 2);
  await canvas.waitUntil('the words are being edited again', EDITING);
  await pressPrimary(editor, 'a', ['selectAll']);
  await send('Input.insertText', { text: 'Other words' });
  await click(editor, outside, 1);
  await waitFor({ what: 'the typed words are in the file', read: lede, until: (text) => text.includes('Other words') });

  await click(editor, outside, 1);
  await pressPrimary(editor, 'z');
  await pressPrimary(editor, 'z');
  await waitFor({ what: 'the first words are back', read: lede, until: (text) => text === 'The first <strong>bold</strong> words.' });
  await webstudio.close();
});
