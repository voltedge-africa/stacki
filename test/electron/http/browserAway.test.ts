// Goal: what can go wrong for a page in a browser and never does for Electron's window ends well. A connection that
// drops is said on screen and comes back by itself or on "Try again", with the project still open and working and what
// the page missed handed to it; a copy
// the browser refuses is made on the press the page then asks for; a picture dropped on the chat shows its preview; a
// link of the site's that asks for the whole window does not get it.
// Method: launchWebstudio, which is the server in this process and this computer's Chromium. Before the page's own scripts run, its `WebSocket` is wrapped
// so the test can cut the line and keep it cut, and its clipboard so that it takes a write only during a click, as
// WebKit's does.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, HEADLINE_SELECTED, makeSite, PROJECT_OPEN, selectOnCanvas, SELECTED_ROWS } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const WRAPPED = `(() => {
  window.suiteLine = 'up';
  window.suiteSockets = [];
  window.suiteDials = 0;
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    constructor(...given) {
      super(...given);
      window.suiteDials += 1;
      window.suiteSockets.push(this);
      if (window.suiteLine === 'cut') {
        this.close();
      }
    }
  };
  window.suiteCopied = [];
  let pressing = false;
  window.addEventListener('click', () => { pressing = true; setTimeout(() => { pressing = false; }); }, true);
  Clipboard.prototype.writeText = (text) => {
    if (!pressing) {
      return Promise.reject(new DOMException('not in a press', 'NotAllowedError'));
    }
    window.suiteCopied.push(text);
    return Promise.resolve();
  };
})();`;

const PAGE = `<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture</title></head>
  <body>
    <h1 class="headline">Walking skeleton</h1>
    <a href="/elsewhere" target="_top" style="position: fixed; inset: auto 0 0 0; height: 200px">Break out</a>
  </body>
</html>
`;

const NOTICE = `document.querySelector('.connection-notice')`;
const railButton = (name: string): string =>
  `[...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)}))`;

test('a dropped connection comes back, a refused copy is made on a press, and the chat shows a dropped picture', async (context) => {
  const root = longTemporaryFolder('webstudio-away-');
  const site = makeSite(root, { page: PAGE });
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT, runAtStart: WRAPPED });
  const { page, until, send } = editorPage(webstudio.page);
  await until('the project is open', PROJECT_OPEN);
  // The site is up, so nothing the page asked for is on its way when the line goes.
  await selectOnCanvas(webstudio, '.headline', HEADLINE_SELECTED);

  await page.evaluate(`(window.suiteLine = 'cut', window.suiteSockets.at(-1).close(), true)`);
  await until('the lost connection is said', `${NOTICE} !== null`);
  const dials = Number(await page.evaluate('window.suiteDials'));
  await page.evaluate(`(${NOTICE}.querySelector('button').click(), true)`);
  await until('the page asked again', `window.suiteDials > ${String(dials)}`);
  assert.equal(await page.evaluate(`${NOTICE} !== null`), true, 'and says so for as long as it lasts');
  await page.evaluate(`(window.suiteLine = 'up', ${NOTICE}?.querySelector('button').click(), true)`);
  await until('the notice is gone', `${NOTICE} === null`);
  // The same page, still in its project, and its calls and events go through again.
  assert.equal(await page.evaluate(PROJECT_OPEN), true);
  await selectOnCanvas(webstudio, 'a', `!${HEADLINE_SELECTED} && ${SELECTED_ROWS}.length > 0`);
  assert.equal(
    await page.evaluate(`window.avb.listFolder({ folder: ${JSON.stringify(site)}, show: 'everything', hidden: 'left-out' }).then((page) => page.ok)`),
    true,
  );

  await page.evaluate(
    `(window.suiteOutcome = undefined, void navigator.clipboard.writeText('made later').then(() => { window.suiteOutcome = 'copied'; }), true)`,
  );
  await until('the page asks for a press', `document.querySelector('.copy-dialog-text')?.textContent === 'made later'`);
  assert.equal(await page.evaluate(`document.activeElement?.textContent`), 'Copy', 'Return is enough');
  await page.evaluate(`(document.activeElement.click(), true)`);
  await until('the copy is made', `window.suiteOutcome === 'copied'`);
  assert.deepEqual(await page.evaluate('window.suiteCopied'), ['made later']);
  await until('the dialog is gone', `document.querySelector('.copy-dialog-text') === null`);

  await page.evaluate(`(${railButton('AI chat')}.click(), true)`);
  await until('the chat is open', `document.querySelector('.ai-composer-row') !== null`);
  await page.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 400;
    canvas.getContext('2d').fillRect(0, 0, 600, 400);
    const picture = await new Promise((resolve) => canvas.toBlob(resolve));
    const dropped = new DataTransfer();
    dropped.items.add(new File([picture], 'photo.png', { type: 'image/png' }));
    document.querySelector('.ai-composer-row').dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await until('the picture’s preview is drawn', `document.querySelector('.ai-attachment.is-image img')?.naturalWidth > 0`);

  // Preview mode, where the site's links work, and a real click: a browser lets a click's page go to the top.
  await page.evaluate(`(document.querySelector('.titlebar button[aria-label^="Preview"]').click(), true)`);
  await until('the site is shown on its own', `document.querySelector('[data-preview-mode-frame="current"]') !== null`);
  const link: unknown = await page.evaluate(
    `(() => { const box = document.querySelector('[data-preview-mode-frame="current"]').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.bottom - 100 }; })()`,
  );
  assert.ok(typeof link === 'object' && link !== null);
  await page.evaluate(`(window.suiteStillHere = true)`);
  const shown = await page.frame(`http://127.0.0.1:${String(webstudio.server.previewPort())}`);
  // The frame's document may still be loading, so it is clicked until it says a click arrived.
  await waitFor({
    what: 'the link is clicked',
    read: async () => {
      await shown.evaluate(`(document.addEventListener('click', () => { window.suiteClicked = true; }, { capture: true, once: true }), true)`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...link, button: 'left', clickCount: 1 });
      }
      return shown.evaluate('window.suiteClicked === true');
    },
    until: (clicked) => clicked === true,
  });
  // As long as going there would take: the same address, asked of the same server.
  const elsewhere = `new URL('/elsewhere', document.querySelector('[data-preview-mode-frame="current"]').src)`;
  await page.evaluate(`fetch(${elsewhere}, { mode: 'no-cors' }).then(() => fetch(${elsewhere}, { mode: 'no-cors' })).then(() => true)`);
  assert.equal(await page.evaluate('window.suiteStillHere'), true, 'the editor is still in the tab');
  // What was asked while the line was cut failed, and the editor says so in the log.
  await webstudio.close({ expectedErrors: [/lost its connection to this page/] });
});
