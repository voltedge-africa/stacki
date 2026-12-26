// Goal: typing over a selection that crosses an inline element or a shared value never leaves the canvas showing words
// the file does not have. When the save is refused the canvas goes back to what the file says, and the person is told.
// Method: launchWebstudio, a selection made in the canvas's editor with the document's own selection (what a drag across
// the two gives), DevTools' own text input, and a click outside to end the edit. The canvas's words and the file are
// what is asserted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { CANVAS, editorPage, EDITOR_VIEWPORT, makeSite, selectOnCanvas, SELECTED_ROWS, type EditorPage } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

const PAGE = `---
const heading = 'Shared heading';
---
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture</title></head>
  <body style="margin: 0; font: 20px/30px sans-serif">
    <p id="span" style="margin: 0; padding: 20px">Start <span class="accent">middle</span> finish</p>
    <p id="bound" style="margin: 0; padding: 20px">Plain <b>{heading}</b> tail</p>
  </body>
</html>
`;

const EDITING = `document.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"], [data-avb-text-editor]') !== null`;

async function click({ send }: EditorPage, at: { readonly x: number; readonly y: number }, times: number): Promise<void> {
  for (let count = 1; count <= times; count += 1) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: count });
    }
  }
}

async function typeAcross(context: TestContext, id: string, top: number) {
  const root = longTemporaryFolder('webstudio-across-');
  const site = makeSite(root, { page: PAGE });
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const before = fs.readFileSync(file, 'utf8');
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  const { page, send } = editor;
  const canvas = await selectOnCanvas(webstudio, `#${id}`, `${SELECTED_ROWS}.includes('p')`);
  const frame: unknown = await page.evaluate(`(() => { const box = ${CANVAS}.getBoundingClientRect(); return { x: box.left, y: box.top }; })()`);
  assert.ok(typeof frame === 'object' && frame !== null && 'x' in frame && 'y' in frame);
  await click(editor, { x: Number(frame.x) + 30, y: Number(frame.y) + top }, 2);
  await canvas.waitUntil('the words are being edited', EDITING);
  // From inside the first word to inside the last, the child between them.
  await canvas.evaluate(
    `(() => { const box = document.querySelector('#${id}'); const nodes = [...box.childNodes].filter((node) => node.nodeType === 3 && node.data.trim() !== ''); const [first, last] = [nodes[0], nodes.at(-1)]; getSelection().setBaseAndExtent(first, 2, last, 3); return true; })()`,
  );
  await send('Input.insertText', { text: '-' });
  await click(editor, { x: Number(frame.x) + 200, y: Number(frame.y) + 400 }, 1);
  const words = `document.querySelector('#${id}').textContent.replace(/\\s+/g, ' ').trim()`;
  return { webstudio, editor, canvas, words, file, before };
}

test('typing across an inline element is saved as the canvas shows it', async (context) => {
  const { webstudio, editor, canvas, words, file, before } = await typeAcross(context, 'span', 35);
  const written = () => fs.readFileSync(file, 'utf8') !== before;
  for (let poll = 0; poll < 400 && !written(); poll += 1) {
    await editor.page.evaluate('new Promise((resolve) => requestAnimationFrame(() => resolve(true)))');
  }
  assert.match(fs.readFileSync(file, 'utf8'), /<p id="span"[^>]*>St-nish<\/p>/);
  await canvas.waitUntil('the canvas shows what the file says', `${words} === 'St-nish'`);
  await webstudio.close();
});

test('typing across a shared value puts the file’s words back and says why', async (context) => {
  const { webstudio, editor, canvas, words, file, before } = await typeAcross(context, 'bound', 105);
  await editor.until('the person is told', `document.body.innerText.includes('holds a value from elsewhere')`);
  await canvas.waitUntil('the canvas shows the file’s words again', `${words} === 'Plain Shared heading tail'`);
  await canvas.waitUntil('no editor is left open on the refused words', `!(${EDITING})`);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  await webstudio.close();
});
