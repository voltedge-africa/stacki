// Goal: a page left open while the server is started again goes on without being loaded again and without a new
// link (openspec server-core, the transport's "Server restarts" scenario): the loss is said on screen, calls made
// meanwhile fail, and once the new launch answers the same page is signed in to it, opens its project on it again by
// itself, and its calls, its project's files and its canvas work as before.
// Method: the built server as a child process on a real Astro site, on a port and a data folder that outlive it, and
// this computer's Chromium on its launch link. The server is stopped and another is started at the same address with
// no project named, so what makes the project work again can only be the page. A value written on `window` before
// the restart is still there after it: the page was never loaded again. Nothing waits on a clock: every step waits
// for what it changes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { openBrowserPage } from '../../helpers/browserPage.ts';
import { CANVAS, editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { startServeProcess } from '../../helpers/serveProcess.ts';

const NOTICE = `document.querySelector('.connection-notice')`;
/** The address the canvas frames, empty until it frames one. */
const CANVAS_SOURCE = `(${CANVAS}?.src ?? '')`;

/** A port nothing listens on now, and the one after it for the canvas's proxy: the system's choice, given back at once. */
async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  assert.ok(address !== null && typeof address === 'object');
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return address.port;
}

test('a page left open goes on after the server is started again: no reload, no new link, its project and canvas working', async (context) => {
  const root = longTemporaryFolder('webstudio-restart-');
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = makeSite(root);
  const port = await freePort();
  const opened = await openBrowserPage(context, { viewport: EDITOR_VIEWPORT });
  const first = await startServeProcess(context, { root, project: site, port, folder: 'kept' });
  await opened.page.load(first.url.href);
  const { page, until, text } = editorPage(opened.page);
  await until('the project is open', PROJECT_OPEN);
  const framedBefore = await text('the canvas frames the site', `${CANVAS_SOURCE}.startsWith('http') ? ${CANVAS_SOURCE} : ''`);
  const canvasBefore = await page.frame(new URL(framedBefore).origin);
  await canvasBefore.waitUntil('the site is drawn', `document.querySelector('.headline')?.textContent === 'Walking skeleton'`, { pollCountMax: 1200 });
  await page.evaluate(`(window.suiteNeverReloaded = 'this page', true)`);
  await canvasBefore.evaluate(`(window.suiteFirstLaunch = true)`);
  const asset = `${first.url.origin}/asset${path.join(site, 'src', 'pages', 'index.astro').split(path.sep).join('/')}`;
  assert.equal(await page.evaluate(`fetch(${JSON.stringify(asset)}).then((answer) => answer.status)`), 200);

  // The server ends under the page.
  first.child.kill('SIGTERM');
  assert.equal(await first.exited, 0);
  await until('the lost connection is said', `${NOTICE} !== null`);
  assert.match(
    String(await page.evaluate(`window.avb.settings().then(() => 'answered', (error) => String(error))`)),
    /lost its connection to this page/,
    'a call made meanwhile fails with a sentence that says why',
  );

  // Another launch at the same address. No project is named: only the page knows which one it has open.
  const second = await startServeProcess(context, { root, port, folder: 'kept' });
  assert.notEqual(second.url.searchParams.get('token'), first.url.searchParams.get('token'));
  await page.evaluate(`(${NOTICE}?.querySelector('button').click(), true)`);
  await until('the notice is gone', `${NOTICE} === null`);
  assert.equal(await page.evaluate('window.suiteNeverReloaded'), 'this page', 'the page was not loaded again');
  assert.equal(await page.evaluate(PROJECT_OPEN), true, 'and is still in its project');

  // Its calls are answered by the new launch, which holds the project again because the page opened it there.
  assert.equal(await page.evaluate(`window.avb.settings().then((settings) => typeof settings)`), 'object');
  await until('the project’s files are served again', `fetch(${JSON.stringify(asset)}).then((answer) => answer.status === 200)`);
  assert.equal(
    await page.evaluate(`window.avb.listFolder({ folder: ${JSON.stringify(site)}, show: 'everything', hidden: 'left-out' }).then((listed) => listed.ok)`),
    true,
  );
  // The site's own server ended with the first launch; the page asked the new one for it, and the canvas shows it again.
  const framedAfter = await text('the canvas frames the site again', `${CANVAS_SOURCE}.startsWith('http') ? ${CANVAS_SOURCE} : ''`);
  const canvasAfter = await page.frame(new URL(framedAfter).origin);
  // A document of its own: the one the first launch's site served is gone from the frame.
  await canvasAfter.waitUntil(
    'the site is drawn again, by the new launch',
    `window.suiteFirstLaunch === undefined && document.querySelector('.headline')?.textContent === 'Walking skeleton'`,
    { pollCountMax: 1200 },
  );
  assert.equal(await page.evaluate('window.suiteNeverReloaded'), 'this page', 'still the same page');

  // What was asked while the server was away failed, and the editor says so in its log.
  await opened.close({ expectedErrors: [/lost its connection to this page/, /Failed to load resource/, /WebSocket connection/, /ERR_CONNECTION_REFUSED/] });
  second.child.kill('SIGTERM');
  assert.equal(await second.exited, 0);
});
