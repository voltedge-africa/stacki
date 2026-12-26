// Goal: an editor at rest wakes for everything that is not rest, with nobody's pointer or key (openspec resource-budget
// 4.6): a page opened by script, and a project handed over by a second launch, both show in a canvas that answers a
// selection; and a click made while one page gives way to the next is answered by the page on its way.
// Method: launchWebstudio (test/helpers/webstudio.ts) on two small sites with a real Astro, in this computer's Chromium. The
// idle time is turned, not waited for (test/helpers/idleClock.ts). The second launch is the services' own door for it
// (`receiveFolder`). One page takes a while to render, so that the change to it can be clicked into; every wait polls
// the state it is about.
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
  SELECTED_ROWS,
} from '../../helpers/editorInBrowser.ts';
import { CLOCK, LIVE_AGAIN, PAST_IDLE_MS, RELEASED } from '../../helpers/idleClock.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

/** A page whose button-sized second heading is where a click is aimed, at the same place on every page made here. */
function pageOf(name: string, renderMs: number): string {
  return `---
await new Promise((resolve) => setTimeout(resolve, ${String(renderMs)}));
---
<html lang="en">
  <head><meta charset="utf-8" /><title>${name}</title><style>body { margin: 0; } h1, h2 { margin: 0; height: 200px; }</style></head>
  <body><h1 class="headline">${name}</h1><h2 class="${name}">Below the headline</h2></body>
</html>
`;
}

/** Clicks the page's row, opening the Pages panel first when it is not on show: script alone, as a driver acts. */
const CLICK_ROW = (route: string): string => `(() => {
  const row = document.querySelector('[data-tooltip="${route}"]');
  if (row === null) { document.querySelector('button[aria-label^="Pages"]')?.click(); return false; }
  row.click();
  return true;
})()`;
const CANVAS_AT = (route: string): string => `(${CANVAS}?.src ?? '').includes('${route}')`;
const selected = (label: string): string => `${SELECTED_ROWS}.includes('${label}')`;

test('a resting editor wakes for a page or a project asked of it, and keeps a click made during the change', async (context) => {
  const root = longTemporaryFolder('webstudio-wake-');
  const site = makeSite(root, { page: pageOf('first', 0) });
  fs.writeFileSync(path.join(site, 'src', 'pages', 'second.astro'), pageOf('second', 0));
  fs.writeFileSync(path.join(site, 'src', 'pages', 'slow.astro'), pageOf('slow', 2_000));
  const other = makeSite(root, { folder: 'other', page: pageOf('other', 0) });
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT, runAtStart: CLOCK });
  const editor = editorPage(webstudio.page);
  const { page } = webstudio;
  await editor.until('the project is open', PROJECT_OPEN);
  await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);
  // Where the second heading of a page is drawn, in the editor's viewport: what a person would aim at.
  const canvas = await webstudio.frame();
  const inFrame = await canvas.evaluate(
    `(() => { const box = document.querySelector('h2').getBoundingClientRect(); return [box.left + 20, box.top + 20]; })()`,
  );
  const frame = await page.evaluate(
    `(() => { const box = ${CANVAS}.getBoundingClientRect(); return [box.left, box.top, box.width / ${CANVAS}.offsetWidth]; })()`,
  );
  assert.ok(Array.isArray(inFrame) && Array.isArray(frame));
  const point = { x: Number(frame[0]) + Number(inFrame[0]) * Number(frame[2]), y: Number(frame[1]) + Number(inFrame[1]) * Number(frame[2]) };

  // A page opened while the editor rests, by script alone: the canvas comes back with that page and stays.
  await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
  await editor.until('the canvas is let go', RELEASED);
  await editor.until('the second page is asked for', CLICK_ROW('/second'));
  await editor.until('the canvas shows the second page', `${LIVE_AGAIN} && ${CANVAS_AT('/second')}`);
  await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);

  // A click while the page before still stands for the one on its way is that page's to answer.
  await editor.until('the slow page is asked for', CLICK_ROW('/slow'));
  await editor.until('the page before covers the change', `document.querySelector('.canvas-press-catcher') !== null`);
  await editor.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await editor.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  await editor.until('the click selected the element of the new page', selected('.slow'));

  // A second launch names another project while the editor rests.
  await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
  await editor.until('the canvas is let go again', RELEASED);
  webstudio.services.receiveFolder(other);
  await editor.until('the other project is open', `${PROJECT_OPEN} && ${LIVE_AGAIN} && ${CANVAS_AT('/')}`);
  await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);
  await editor.until('its own page is in the canvas', `${SELECTED_ROWS}.includes('.headline')`);
  const last = await webstudio.frame();
  await last.waitUntil('the canvas is the other project’s', `document.querySelector('h1').textContent === 'other'`);

  await webstudio.close();
});
