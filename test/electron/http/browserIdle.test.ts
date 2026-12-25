// Goal: an editor nobody uses lets its canvas's page go and loses nothing by it (openspec resource-budget 4.6), and a
// click made on a canvas whose page is not on show yet is not lost (browser-parity 7.2). After the idle time the frame
// is gone and a still picture stands in its place, with the selection kept; a pointer that moves brings the page back
// at the same scroll with the same selection; a click on the still picture brings the page back and is answered by
// it, as a click on what the picture showed at that point.
// Method: launchStacki (test/helpers/stacki.ts) on a small site with a real Astro, in this computer's Chromium. The
// idle time is not waited for: before the page's own scripts run, its clock (`Date.now`) and its long timers are
// wrapped so that the suite turns the clock forward and the timers that came due run at once. Every wait polls the
// state it is about; the moves and the click are the browser's own input events.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { CANVAS, editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN, selectOnCanvas, SELECTED_ROWS } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchStacki, type BrowserDocument, type BrowserPage } from '../../helpers/stacki.ts';

/**
 * The suite's clock. A timer of four seconds or more is also kept in a table, and `suiteAdvance` adds to what
 * `Date.now` answers and runs the kept timers that are due by the new time: what a wait of that long does, without
 * the wait. Shorter timers are the browser's own.
 */
const CLOCK = `(() => {
  let aheadMs = 0;
  const realNow = Date.now.bind(Date);
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  const long = new Map();
  Date.now = () => realNow() + aheadMs;
  window.setTimeout = (callback, delayMs, ...rest) => {
    if (typeof callback !== 'function' || !(delayMs >= 4000)) {
      return realSet(callback, delayMs, ...rest);
    }
    const id = realSet(() => { long.delete(id); callback(...rest); }, delayMs);
    long.set(id, { run: () => callback(...rest), dueMs: Date.now() + delayMs });
    return id;
  };
  window.clearTimeout = (id) => { long.delete(id); realClear(id); };
  window.suiteAdvance = (ms) => {
    aheadMs += ms;
    for (const [id, timer] of [...long]) {
      if (timer.dueMs <= Date.now()) {
        long.delete(id);
        realClear(id);
        timer.run();
      }
    }
    return true;
  };
})();`;

/** Longer than the page's idle time (src/lib/pageIdle.ts, PAGE_IDLE_LIMITS.untouchedMs). */
const PAST_IDLE_MS = 41_000;

// Taller than the canvas, so that where it is scrolled to is something to lose.
const PAGE = `<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Fixture</title>
    <style>
      body { margin: 0; }
      section { min-height: 900px; padding: 40px; }
      .middle p { margin: 0 0 60px; padding: 20px; }
    </style>
  </head>
  <body>
    <section class="hero"><h1 class="headline">Walking skeleton</h1></section>
    <section class="middle">
      <p class="lede">The first paragraph of the fixture.</p>
      <p class="aside">The second paragraph of the fixture.</p>
    </section>
    <section class="last"><p class="closing">The last paragraph.</p></section>
  </body>
</html>
`;

const SCROLLED_TO = 700;
const STILL = `document.querySelector('img.canvas-still')`;
/** The page is let go: no frame, and its picture in its place. */
const RELEASED = `${CANVAS} === null && ${STILL}?.dataset.canvasStill === 'released'`;
/** The page is on show again: its frame is visible and nothing covers it. */
const LIVE_AGAIN = `${STILL} === null && ${CANVAS} !== null && getComputedStyle(${CANVAS}).visibility === 'visible' && document.querySelector('.canvas-press-catcher') === null`;
const selected = (label: string): string => `${SELECTED_ROWS}.includes(${JSON.stringify(label)})`;

/** Where the middle of an element of the canvas is in the page's viewport, whatever the canvas is scaled to. */
async function pointOnCanvas(page: BrowserPage, canvas: BrowserDocument, selector: string): Promise<{ readonly x: number; readonly y: number }> {
  const inFrame = await canvas.evaluate(
    `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })()`,
  );
  const frame = await page.evaluate(
    `(() => { const box = ${CANVAS}.getBoundingClientRect(); return [box.left, box.top, box.width / ${CANVAS}.offsetWidth]; })()`,
  );
  assert.ok(Array.isArray(inFrame) && Array.isArray(frame));
  const scale = Number(frame[2]);
  return { x: Number(frame[0]) + Number(inFrame[0]) * scale, y: Number(frame[1]) + Number(inFrame[1]) * scale };
}

test('an idle editor lets its canvas go, and a move or a click brings it back as it was', async (context) => {
  const root = longTemporaryFolder('stacki-idle-');
  const site = makeSite(root, { page: PAGE });
  const stacki = await launchStacki(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT, runAtStart: CLOCK });
  const editor = editorPage(stacki.page);
  const { page } = stacki;
  await editor.until('the project is open', PROJECT_OPEN);

  // A selection, and a place on the page: what a person would lose.
  const first = await selectOnCanvas(stacki, '.lede', selected('.lede'));
  await first.evaluate(`(scrollTo(0, ${String(SCROLLED_TO)}), true)`);
  await first.waitUntil('the canvas is scrolled', `Math.round(scrollY) === ${String(SCROLLED_TO)}`);
  const aside = await pointOnCanvas(page, first, '.aside');
  const chrome = await page.centre('.structure-node .label');

  // Nobody touches the editor for the idle time: the page is unloaded and its picture stands in.
  await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
  await editor.until('the canvas is let go, its picture on show', RELEASED);
  assert.equal(await page.evaluate(selected('.lede')), true, 'the selection is the editor’s, and stays');
  assert.equal(await page.evaluate(`${STILL}.src.startsWith('data:image/')`), true, 'the picture is held by the page, not asked of the site');

  // A pointer that moves, anywhere in the editor: the page loads behind its picture and is shown where it was.
  await page.mouseMove(chrome.x, chrome.y);
  await editor.until('the canvas is live again', LIVE_AGAIN);
  const second = await stacki.frame();
  await second.waitUntil('the page is scrolled to where it was', `Math.round(scrollY) === ${String(SCROLLED_TO)}`);
  assert.equal(await page.evaluate(selected('.lede')), true, 'the same element is selected');

  // Idle again, and this time a click on the picture: it brings the page back and is the page's to answer.
  await page.evaluate(`window.suiteAdvance(${String(PAST_IDLE_MS)})`);
  await editor.until('the canvas is let go a second time', RELEASED);
  await page.mouseMove(aside.x, aside.y);
  await editor.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: aside.x, y: aside.y, button: 'left', buttons: 1, clickCount: 1 });
  await editor.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: aside.x, y: aside.y, button: 'left', buttons: 0, clickCount: 1 });
  await editor.until('the canvas is live after the click', LIVE_AGAIN);
  await editor.until('the click selected what the picture showed there', selected('.aside'));
  const third = await stacki.frame();
  await third.waitUntil('the page is still where it was', `Math.round(scrollY) === ${String(SCROLLED_TO)}`);

  await stacki.close();
});
