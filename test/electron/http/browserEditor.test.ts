// Goal: the real editor works in a real browser with no Electron anywhere: the built interface, served by the built
// headless server, opens the project it was started on, shows the page's tree, shows the site in the canvas through
// the preview proxy, selects what is clicked on the canvas, writes a style edit to the file on disk, shows the
// edited site without a reload of the editor, and undoes and redoes the edit with the menu's keys, pressed in the
// canvas and in the page, which a browser tab has no menu for.
// Method: the server as a child process on a small site with a real Astro (Studio's install), and this computer's
// Chromium driven over its DevTools pipe (electron/host/node/headlessBrowser.ts). The page is driven by script. The
// canvas is another origin, which the page cannot reach into, so a small actor is put in every document before its
// own scripts; inside the canvas it clicks, presses keys and reads a computed style when the page asks it to. What
// reached disk is read from disk. Every wait polls the state it is about. The suite is skipped where no browser of
// the Chromium family is installed. When STACKI_SERVE_MEASURES names a file it also writes the server's memory and
// the time from process start to a usable editor there, for docs/plans/thin-client.md's budget.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { findBrowser, type BrowserHost } from '#dist/electron/host/node/browserFinder.js';
import { withHeadlessPage, type HeadlessPage } from '#dist/electron/host/node/headlessBrowser.js';
import { linkStudioModules } from '../../helpers/linkedStudioModules.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { startServeProcess } from '../../helpers/serveProcess.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const here: BrowserHost = { platform: process.platform, environment: process.env, homeDirectory: os.homedir(), temporaryDirectory: os.tmpdir() };
const installed = findBrowser(here);
// The built interface is what a browser is served; a tree that was never built has none to serve.
const built = fs.existsSync(path.resolve('dist/renderer/index.html')) && fs.existsSync(path.resolve('dist/electron/preload/frameScript.js'));
const browserTest = test.runIf(installed.ok && built);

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

// Put in every document before its own scripts. In a frame it does what the page asks of it by message, since the
// page cannot reach into another origin's document; in the page it only gathers the frame's answers.
const ACTOR = `(() => {
  if (window.parent === window) {
    window.suiteAnswers = [];
    window.addEventListener('message', (event) => {
      if (event.data !== null && typeof event.data === 'object' && event.data.suiteAnswer !== undefined) {
        window.suiteAnswers.push(event.data.suiteAnswer);
      }
    });
    return;
  }
  window.addEventListener('message', (event) => {
    const ask = event.data !== null && typeof event.data === 'object' ? event.data.suiteAsk : undefined;
    if (ask === undefined) {
      return;
    }
    if (ask.kind === 'click') {
      const element = document.querySelector(ask.selector);
      const box = element.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, composed: true, button: 0, view: window };
      element.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1, isPrimary: true, buttons: 1 }));
      element.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
      element.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mouseup', at));
      element.dispatchEvent(new MouseEvent('click', at));
    } else if (ask.kind === 'key') {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { ...ask.press, bubbles: true, cancelable: true, composed: true }));
    } else if (ask.kind === 'width') {
      const element = document.querySelector(ask.selector);
      window.parent.postMessage({ suiteAnswer: { id: ask.id, value: element === null ? 'missing' : getComputedStyle(element).width } }, '*');
    }
  });
})();`;

const CANVAS = `document.querySelector('iframe[title="Site preview"]')`;

/** Asks the canvas's document to do something (the actor above). */
function askCanvas(page: HeadlessPage, ask: Readonly<Record<string, unknown>>): Promise<unknown> {
  return page.evaluate(`(${CANVAS}.contentWindow.postMessage({ suiteAsk: ${JSON.stringify(ask)} }, '*'), true)`);
}

/** The rows of the Navigator that are selected, by their text. */
const SELECTED_ROWS = `[...document.querySelectorAll('.structure-node.selected .label')].map((label) => label.textContent.trim())`;

/** The menu's undo key on this computer's keyboard. */
const undoPress = { key: 'z', ctrlKey: process.platform !== 'darwin', metaKey: process.platform === 'darwin' };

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

browserTest('in a browser the editor opens the project, selects on the canvas, saves an edit and undoes it with the menu keys', async (context) => {
  assert.ok(installed.ok);
  const root = longTemporaryFolder('stacki-browser-editor-');
  const site = makeSite(root);
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const server = await startServeProcess(context, { root, project: site });
  const onDisk = (what: string, until: (source: string) => boolean): Promise<string> =>
    waitFor({ what, read: () => fs.readFileSync(file, 'utf8'), until, pollCountMax: 400 });

  const visit = await withHeadlessPage({ browser: installed.value, viewport: { width: 1500, height: 900 }, timeoutMs: 150_000 }, async (page) => {
    const inPage = <Value>(what: string, expression: string, until: (value: unknown) => value is Value): Promise<Value> =>
      // A real Astro starts its dev server on the first open: a minute covers a cold one on a loaded runner.
      waitFor({ what, read: () => page.evaluate(expression), until, pollCountMax: 1200 }).then((value) => {
        assert.ok(until(value));
        return value;
      });
    const isTrue = (value: unknown): value is true => value === true;
    const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

    await page.runAtStart(ACTOR);
    // The launch link: the token is exchanged for the session and the page lands on the interface.
    await page.load(server.url.href, { timeoutMs: 30_000 });
    assert.equal(await page.evaluate('location.href'), `${server.url.origin}/`);
    // The bridge is the page's own, built over the socket; paths are the server's, keys this browser's.
    assert.equal(await page.evaluate('typeof window.avb.readPage'), 'function');
    assert.equal(await page.evaluate('window.avb.platform'), process.platform);
    assert.equal(await page.evaluate('document.documentElement.dataset.platform'), 'browser');
    assert.equal(await page.evaluate('window.stackiBoot.seed.pendingProject'), site);

    // The project is open: the page's tree is in the Navigator.
    await inPage(
      'the Navigator lists the page',
      `['html', 'head', 'body'].every((tag) => [...document.querySelectorAll('.structure-node .label')].some((label) => label.textContent.trim() === tag))`,
      isTrue,
    );
    const interactiveAtMs = performance.now();

    // The canvas holds the site, from the proxy's own port, not the dev server's and not the editor's.
    const canvasAddress = await inPage('the canvas frame has an address', `${CANVAS}?.src ?? ''`, isText);
    const canvas = new URL(canvasAddress);
    assert.equal(canvas.hostname, '127.0.0.1');
    assert.notEqual(canvas.port, server.url.port);
    await inPage(
      'the site answers in the canvas',
      `(${CANVAS}.contentWindow.postMessage({ suiteAsk: { kind: 'width', id: 'first', selector: '.headline' } }, '*'), window.suiteAnswers.some((answer) => answer.id === 'first' && answer.value.endsWith('px')))`,
      isTrue,
    );

    // A click on the canvas selects that element in the Navigator: the frame script is in the site's document.
    await inPage(
      'the clicked heading is selected',
      `(${CANVAS}.contentWindow.postMessage({ suiteAsk: { kind: 'click', selector: '.headline' } }, '*'), ${SELECTED_ROWS}.includes('.headline'))`,
      isTrue,
    );

    // A style edit, typed into the Style panel's Width field, reaches the file.
    await inPage('the Width field is shown', `document.querySelector('input[aria-label="Width"]') !== null`, isTrue);
    await page.evaluate(`(() => {
      const field = document.querySelector('input[aria-label="Width"]');
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '321px');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      field.blur();
      return true;
    })()`);
    const edited = await onDisk('the edit is in the file', (source) => source.includes('width: 321px'));
    assert.ok(edited.includes('.headline'), "the rule is the heading's");
    assert.ok(edited.includes('<h1 class="headline">Walking skeleton</h1>'), 'the markup is as it was');

    // The canvas shows the edited site: the dev server's live reload reached the frame through the proxy.
    await inPage(
      'the canvas shows the new width',
      `(${CANVAS}.contentWindow.postMessage({ suiteAsk: { kind: 'width', id: 'edited', selector: '.headline' } }, '*'), window.suiteAnswers.some((answer) => answer.id === 'edited' && answer.value === '321px'))`,
      isTrue,
    );
    assert.equal(await page.evaluate('typeof window.avb.readPage'), 'function', 'the editor itself was not reloaded');

    // The menu's undo key, pressed while the canvas has the keyboard, is forwarded to the page and undoes the edit.
    await askCanvas(page, { kind: 'key', press: undoPress });
    await onDisk('undo took the edit out of the file', (source) => !source.includes('321px'));
    // The redo key pressed in the page itself, outside any field, puts it back. The file changes before the page has
    // heard that its undo is done, and a redo pressed in that gap finds nothing to redo: on a loaded computer the gap
    // is long enough to land in (it failed the gate twice and never alone). So the key is pressed until the edit is
    // back; a redo with nothing left to redo changes nothing, so pressing again cannot put back more than was undone.
    const redoPress = `(document.activeElement?.blur?.(), document.body.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ ...undoPress, key: 'Z', shiftKey: true, bubbles: true, cancelable: true })})), true)`;
    await waitFor({
      what: 'redo put the edit back',
      read: async () => {
        const current = fs.readFileSync(file, 'utf8');
        if (!current.includes('width: 321px')) {
          await page.evaluate(redoPress);
        }
        return fs.readFileSync(file, 'utf8');
      },
      until: (source) => source.includes('width: 321px'),
      // Half a second between presses is longer than a redo takes, so a press does not land on one still running.
      pollIntervalMs: 500,
      pollCountMax: 60,
    });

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

  // For the plan's budget (docs/plans/thin-client.md): written for a person when STACKI_SERVE_MEASURES names a file,
  // asserted nowhere, since every figure depends on the computer.
  const measures = process.env['STACKI_SERVE_MEASURES'];
  if (measures !== undefined && measures !== '') {
    const line = {
      readyMs: Math.round(server.readyAtMs - server.startedAtMs),
      interactiveMs: Math.round(visit.value.interactiveAtMs - server.startedAtMs),
      serverPssKilobytes: visit.value.serverKilobytes,
      childrenPssKilobytes: visit.value.childrenKilobytes,
      childCount: visit.value.childCount,
    };
    fs.appendFileSync(measures, `${JSON.stringify(line)}\n`);
  }
});
