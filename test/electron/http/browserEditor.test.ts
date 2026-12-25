// Goal: the real editor works in a real browser with no Electron anywhere: the built interface, served by the built
// headless server, opens the project it was started on, shows the page's tree, shows the site in the canvas through
// the preview proxy, selects what is clicked on the canvas, writes a style edit to the file on disk, shows the
// edited site without a reload of the editor, and undoes and redoes the edit with the menu's keys, pressed in the
// canvas and in the page, which a browser tab has no menu for.
// Method: the server as a child process on a small site with a real Astro (Studio's install), and this computer's
// Chromium (test/helpers/editorInBrowser.ts), whose actor inside the canvas clicks, presses keys and reads a computed
// style when the page asks it to. What reached disk is read from disk. Every wait polls the state it is about. The
// suite is skipped where no browser of the Chromium family is installed. When STACKI_SERVE_MEASURES names a file it also writes the server's memory and
// the time from process start to a usable editor there, for docs/plans/thin-client.md's budget.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import type { HeadlessPage } from '#dist/electron/host/node/headlessBrowser.js';
import { CANVAS, hasBrowser, inBrowser, makeSite, SELECTED_ROWS } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { startServeProcess } from '../../helpers/serveProcess.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const browserTest = test.runIf(hasBrowser);

/** Asks the canvas's document to do something (the actor above). */
function askCanvas(page: HeadlessPage, ask: Readonly<Record<string, unknown>>): Promise<unknown> {
  return page.evaluate(`(${CANVAS}.contentWindow.postMessage({ suiteAsk: ${JSON.stringify(ask)} }, '*'), true)`);
}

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
  const root = longTemporaryFolder('stacki-browser-editor-');
  const site = makeSite(root);
  const file = path.join(site, 'src', 'pages', 'index.astro');
  const server = await startServeProcess(context, { root, project: site });
  const onDisk = (what: string, until: (source: string) => boolean): Promise<string> =>
    waitFor({ what, read: () => fs.readFileSync(file, 'utf8'), until, pollCountMax: 400 });

  const visit = await inBrowser(server.url.href, async ({ page }) => {
    const inPage = <Value>(what: string, expression: string, until: (value: unknown) => value is Value): Promise<Value> =>
      // A real Astro starts its dev server on the first open: a minute covers a cold one on a loaded runner.
      waitFor({ what, read: () => page.evaluate(expression), until, pollCountMax: 1200 }).then((value) => {
        assert.ok(until(value));
        return value;
      });
    const isTrue = (value: unknown): value is true => value === true;
    const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

    // The launch link: the token was exchanged for the session and the page landed on the interface.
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
    // On the canvas too, by when the page has heard of its own undo: a key that came before would find nothing to redo.
    await inPage(
      'the canvas is without the width',
      `(${CANVAS}.contentWindow.postMessage({ suiteAsk: { kind: 'width', id: 'undone', selector: '.headline' } }, '*'), window.suiteAnswers.some((answer) => answer.id === 'undone' && answer.value.endsWith('px') && answer.value !== '321px'))`,
      isTrue,
    );
    // The redo key pressed in the page itself, outside any field, puts it back.
    await page.evaluate(
      `(document.activeElement?.blur?.(), document.body.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ ...undoPress, key: 'Z', shiftKey: true, bubbles: true, cancelable: true })})), true)`,
    );
    await onDisk('redo put the edit back', (source) => source.includes('width: 321px'));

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

  // For the plan's budget (docs/plans/thin-client.md): written for a person when STACKI_SERVE_MEASURES names a file,
  // asserted nowhere, since every figure depends on the computer.
  const measures = process.env['STACKI_SERVE_MEASURES'];
  if (measures !== undefined && measures !== '') {
    const line = {
      readyMs: Math.round(server.readyAtMs - server.startedAtMs),
      interactiveMs: Math.round(visit.interactiveAtMs - server.startedAtMs),
      serverPssKilobytes: visit.serverKilobytes,
      childrenPssKilobytes: visit.childrenKilobytes,
      childCount: visit.childCount,
    };
    fs.appendFileSync(measures, `${JSON.stringify(line)}\n`);
  }
});
