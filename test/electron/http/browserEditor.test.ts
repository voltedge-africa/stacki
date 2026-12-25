// Goal: the real editor works in a real browser with no Electron anywhere: the built interface, served by the
// server, opens the project it was started on, shows the page's tree, shows the site in the canvas through the
// preview proxy, selects what is clicked on the canvas, writes a style edit to the file on disk, shows the edited
// site without a reload of the editor, and undoes and redoes the edit with the menu's keys, pressed in the canvas
// and in the page, which a browser tab has no menu for.
// Method: launchStacki (test/helpers/stacki.ts) on a small site with a real Astro (Studio's install): the server in
// this process on ports the system gives, and this computer's Chromium driven over its DevTools pipe with real mouse
// and key events. The canvas is another origin; its document is read through its own execution context. What reached
// disk is read from disk; the site's own document tries the editor's socket and is refused. Every wait polls the
// state it is about, and the page must end without an error. Skipped
// where no browser of the Chromium family is installed (failed instead under STACKI_REQUIRE_BROWSER=1).
// When STACKI_SERVE_MEASURES names a file, a second test runs the built server as a process of its own and writes its
// memory and the time from process start to a usable editor there, for docs/plans/thin-client.md's budget.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { withHeadlessPage } from '#dist/electron/host/node/headlessBrowser.js';
import { linkStudioModules } from '../../helpers/linkedStudioModules.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { startServeProcess } from '../../helpers/serveProcess.ts';
import { launchStacki, requireBrowser, type BrowserDocument, type BrowserPage } from '../../helpers/stacki.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const PAGE = `---
const title = 'Fixture';
---
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>{title}</title>
    <style>
      .hero { padding: 40px; }
      .lede { color: rgb(10, 20, 30); }
    </style>
  </head>
  <body>
    <section class="hero">
      <h1 class="headline">Walking skeleton</h1>
      <p class="lede">The first paragraph of the fixture.</p>
    </section>
  </body>
</html>
`;

/** A small Astro site that its dev server can run: the packages are Studio's installs, the caches its own. */
function makeSite(root: string): string {
  const site = path.join(root, 'site');
  fs.mkdirSync(path.join(site, 'src', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(site, 'package.json'), JSON.stringify({ name: 'fixture-site', type: 'module', private: true, dependencies: { astro: '*' } }));
  fs.writeFileSync(path.join(site, 'astro.config.mjs'), "import { defineConfig } from 'astro/config';\nexport default defineConfig({});\n");
  fs.writeFileSync(path.join(site, 'src', 'pages', 'index.astro'), PAGE);
  linkStudioModules(path.join(site, 'node_modules'));
  return site;
}

const CANVAS = `document.querySelector('iframe[title="Site preview"]')`;

/** Every tag the Navigator shows the page's tree with. */
const NAVIGATOR_LISTS_PAGE = `['html', 'head', 'body'].every((tag) => [...document.querySelectorAll('.structure-node .label')].some((label) => label.textContent.trim() === tag))`;

/** The rows of the Navigator that are selected, by their text. */
const SELECTED_ROWS = `[...document.querySelectorAll('.structure-node.selected .label')].map((label) => label.textContent.trim())`;

/** The menu's undo key on this computer's keyboard. */
const commandKey = process.platform === 'darwin' ? ({ meta: true } as const) : ({ ctrl: true } as const);

/** A real click on an element of the canvas: the frame's offset in the page plus the element's middle in the frame. */
async function clickInCanvas(page: BrowserPage, canvas: BrowserDocument, selector: string): Promise<void> {
  const inFrame = await canvas.evaluate(
    `(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })()`,
  );
  const frame = await page.evaluate(`(() => { const box = ${CANVAS}.getBoundingClientRect(); return [box.left, box.top]; })()`);
  assert.ok(Array.isArray(inFrame) && Array.isArray(frame));
  const [x, y] = [Number(frame[0]) + Number(inFrame[0]), Number(frame[1]) + Number(inFrame[1])];
  await page.mouseMove(x, y);
  await page.raw.protocol.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await page.raw.protocol.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

test('in a browser the editor opens the project, selects on the canvas, saves an edit and undoes it with the menu keys', async (context) => {
  const root = longTemporaryFolder('stacki-browser-editor-');
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = makeSite(root);
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const stacki = await launchStacki(context, { project: site, userData: path.join(root, 'data'), viewport: { width: 1500, height: 900 } });
  const { page } = stacki;
  const onDisk = (what: string, until: (source: string) => boolean): Promise<string> =>
    waitFor({ what, read: () => fs.readFileSync(file, 'utf8'), until, pollCountMax: 400 });

  // The launch link: the token was exchanged for the session and the page landed on the interface.
  assert.equal(await page.evaluate('location.href'), `${stacki.server.url.origin}/`);
  // The bridge is the page's own, built over the socket; paths are the server's, keys this browser's.
  assert.equal(await page.evaluate('typeof window.avb.readPage'), 'function');
  assert.equal(await page.evaluate('window.avb.platform'), process.platform);
  assert.equal(await page.evaluate('document.documentElement.dataset.platform'), 'browser');
  assert.equal(await page.evaluate('window.stackiBoot.seed.pendingProject'), site);

  // The project is open: the page's tree is in the Navigator.
  await page.waitUntil('the Navigator lists the page', NAVIGATOR_LISTS_PAGE, { pollCountMax: 1200 });

  // The canvas holds the site, from the proxy's own port, not the dev server's and not the editor's.
  const canvas = await stacki.frame();
  const canvasAddress = new URL(String(await page.evaluate(`${CANVAS}.src`)));
  assert.equal(canvasAddress.hostname, '127.0.0.1');
  assert.notEqual(canvasAddress.port, String(stacki.server.port));
  assert.equal(stacki.server.previewPort(), Number(canvasAddress.port));
  await canvas.waitUntil('the site answers in the canvas', `getComputedStyle(document.querySelector('.headline')).width.endsWith('px')`, {
    pollCountMax: 1200,
  });

  // The site in the canvas cannot call the services: its document is refused the editor's socket, though the browser
  // sends it the session cookie (Electron answered only its window's top frame; lib/ipcSenders.ts).
  const fromSite = await canvas.evaluate(`new Promise((resolve) => {
    const socket = new WebSocket('ws://127.0.0.1:${String(stacki.server.port)}/socket');
    socket.onopen = () => (socket.close(), resolve('opened'));
    socket.onerror = () => resolve('refused');
  })`);
  assert.equal(fromSite, 'refused');

  // A click on the canvas selects that element in the Navigator: the frame script is in the site's document.
  await clickInCanvas(page, canvas, '.headline');
  await page.waitUntil('the clicked heading is selected', `${SELECTED_ROWS}.includes('.headline')`);

  // A style edit, typed into the Style panel's Width field, reaches the file.
  await page.waitUntil('the Width field is shown', `document.querySelector('input[aria-label="Width"]') !== null`);
  await page.click('input[aria-label="Width"]');
  await page.press({ key: 'a', ...commandKey });
  await page.type('321px');
  await page.press({ key: 'Enter' });
  const edited = await onDisk('the edit is in the file', (source) => source.includes('width: 321px'));
  assert.ok(edited.includes('.headline'), "the rule is the heading's");
  assert.ok(edited.includes('<h1 class="headline">Walking skeleton</h1>'), 'the markup is as it was');

  // The canvas shows the edited site: the dev server's live reload reached the frame through the proxy.
  const reloaded = await stacki.frame();
  await reloaded.waitUntil('the canvas shows the new width', `getComputedStyle(document.querySelector('.headline')).width === '321px'`, { pollCountMax: 400 });
  assert.equal(await page.evaluate('typeof window.avb.readPage'), 'function', 'the editor itself was not reloaded');

  // The menu's undo key, pressed while the canvas has the keyboard, is forwarded to the page and undoes the edit.
  await clickInCanvas(page, reloaded, '.lede');
  await page.press({ key: 'z', ...commandKey });
  await onDisk('undo took the edit out of the file', (source) => !source.includes('321px'));
  // The redo key pressed in the page itself, outside any field, puts it back.
  await page.evaluate('(document.activeElement?.blur?.(), true)');
  await page.click('.structure-node .label');
  await page.press({ key: 'Z', code: 'KeyZ', shift: true, ...commandKey });
  await onDisk('redo put the edit back', (source) => source.includes('width: 321px'));

  await stacki.close();
});

const measures = process.env['STACKI_SERVE_MEASURES'];

/** What a process holds, in kilobytes, with shared pages divided among their sharers (Linux's Pss). Undefined elsewhere. */
function proportionalKilobytes(pid: number): number | undefined {
  try {
    const found = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8'))?.[1];
    return found === undefined ? undefined : Number(found);
  } catch {
    return undefined;
  }
}

/** The processes `pid` started, and theirs: the site's dev server and the services' helpers. Linux only; empty elsewhere. */
function descendants(pid: number): readonly number[] {
  const parentOf = new Map<number, number>();
  let listed: readonly string[] = [];
  try {
    listed = fs.readdirSync('/proc');
  } catch {
    return [];
  }
  for (const entry of listed) {
    if (/^\d+$/.test(entry)) {
      try {
        // `pid (name) state ppid …`: the name may hold spaces and brackets, so the fields are read after its last bracket.
        const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
        parentOf.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
      } catch {
        // A process that ended between the listing and the read is nobody's child any more.
      }
    }
  }
  const found: number[] = [];
  // Each process is visited once: the table is finite and a process has one parent.
  for (let queue = [pid]; queue.length > 0;) {
    const next = queue.flatMap((parent) => [...parentOf].filter(([, owner]) => owner === parent).map(([child]) => child));
    found.push(...next);
    queue = next;
  }
  return found;
}

// For the plan's budget (docs/plans/thin-client.md): the built server as its own process, so its memory is its own.
// Written for a person, asserted nowhere, since every figure depends on the computer.
test.runIf(measures !== undefined && measures !== '')('the served editor’s memory and time to interactive, measured for the budget', async (context) => {
  const browser = requireBrowser(context);
  const root = longTemporaryFolder('stacki-browser-measure-');
  const site = makeSite(root);
  const server = await startServeProcess(context, { root, project: site });
  const visit = await withHeadlessPage({ browser, viewport: { width: 1500, height: 900 }, timeoutMs: 150_000 }, async (page) => {
    await page.load(server.url.href, { timeoutMs: 30_000 });
    await waitFor({
      what: 'the Navigator lists the page',
      read: () => page.evaluate(NAVIGATOR_LISTS_PAGE),
      until: (value) => value === true,
      pollCountMax: 1200,
    });
    const interactiveAtMs = performance.now();
    const serverPid = server.child.pid;
    assert.ok(serverPid !== undefined);
    const children = descendants(serverPid).map(proportionalKilobytes);
    return {
      interactiveAtMs,
      serverKilobytes: proportionalKilobytes(serverPid),
      childrenKilobytes: children.reduce<number>((sum, each) => sum + (each ?? 0), 0),
      childCount: children.length,
    };
  });
  assert.ok(visit.ok, visit.ok ? '' : `${visit.error.kind}: ${visit.error.detail}`);
  const line = {
    readyMs: Math.round(server.readyAtMs - server.startedAtMs),
    interactiveMs: Math.round(visit.value.interactiveAtMs - server.startedAtMs),
    serverPssKilobytes: visit.value.serverKilobytes,
    childrenPssKilobytes: visit.value.childrenKilobytes,
    childCount: visit.value.childCount,
  };
  fs.appendFileSync(measures ?? '', `${JSON.stringify(line)}\n`);
});
