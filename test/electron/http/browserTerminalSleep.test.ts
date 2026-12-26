// Goal: a terminal nobody sees costs the page nothing and loses nothing. Hidden, its xterm leaves the page while the
// server holds its text and what the shell prints meanwhile; shown, it is back with every line, at the line it was
// scrolled to, and the shell still takes what is typed.
// Method: launchWebstudio with this computer's Chromium and a real shell. The shell waits for a file the test makes once
// the terminal has left the page, so the second batch of lines is printed to a terminal that is not there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor, waitForSteady } from '../../helpers/waitFor.mts';

const posix = test.skipIf(process.platform === 'win32');
const DOCK_BUTTON = `document.querySelector('.titlebar button[aria-label*="erminal"]')`;
const ROWS = `[...document.querySelectorAll('.term-host .xterm-rows > div')].map((row) => row.textContent.trimEnd())`;

posix('a hidden terminal leaves the page and comes back with every line, where it was scrolled to', async (context) => {
  const root = longTemporaryFolder('webstudio-terminal-sleep-');
  const site = makeSite(root);
  const go = path.join(root, 'go');
  const done = path.join(root, 'done');
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const { page, until, send } = editorPage(webstudio.page);
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(`(window.suiteTyped = '', window.avb.onTerminalData((given) => { window.suiteTyped += given.data; }), true)`);
  await page.evaluate(`(${DOCK_BUTTON}.click(), true)`);
  await until('the terminal is open', `document.querySelector('.term-host .xterm') !== null`);
  // What is typed before the shell has its prompt may be thrown away as it starts.
  await waitForSteady({
    what: 'the prompt is there',
    read: () => page.evaluate('window.suiteTyped'),
    until: (typed) => typed !== '',
    steadyPollCount: 20,
    pollCountMax: 1_200,
  });
  const type = async (command: string): Promise<void> => {
    await page.evaluate(`(document.querySelector('.term-host .xterm-helper-textarea').focus(), true)`);
    await send('Input.insertText', { text: command });
    for (const phase of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type: phase, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: phase === 'keyDown' ? '\r' : '' });
    }
  };
  const rows = async (): Promise<readonly string[]> => {
    const read: unknown = await page.evaluate(ROWS);
    assert.ok(Array.isArray(read));
    return read.map(String);
  };
  // Wheel over the terminal, as a person scrolls it.
  const wheel = async (deltaY: number): Promise<void> => {
    const at: unknown = await page.evaluate(
      `(() => { const box = document.querySelector('.term-host .xterm-screen').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
    );
    assert.ok(typeof at === 'object' && at !== null);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, deltaY, ...at });
  };
  // One wheel event moves a few rows however far it says, so the wheel turns until the row is there.
  const wheelTo = async (row: string, deltaY: number): Promise<void> => {
    const read = async (): Promise<readonly string[]> => {
      await wheel(deltaY);
      return rows();
    };
    await waitFor({ what: `${row} on screen`, read, until: (shown) => shown.includes(row), pollCountMax: 1_200, pollIntervalMs: 10 });
  };

  await type(`seq -f 'row %g' 1 300; until [ -e '${go}' ]; do sleep 0.1; done; seq -f 'row %g' 301 600; : > '${done}'`);
  await waitFor({ what: 'the first rows', read: rows, until: (shown) => shown.includes('row 300'), pollCountMax: 600 });
  await wheel(-2_000);
  const before = await waitForSteady({ what: 'the view is scrolled up', read: rows, until: (shown) => !shown.includes('row 300') });

  await page.evaluate(`(${DOCK_BUTTON}.click(), true)`);
  await until('the hidden terminal has left the page', `document.querySelector('.term-host .xterm') === null`);
  fs.writeFileSync(go, '');
  await waitFor({ what: 'the shell to print the rest', read: () => fs.existsSync(done), until: (there) => there, pollCountMax: 600 });

  await page.evaluate(`(${DOCK_BUTTON}.click(), true)`);
  await waitFor({ what: 'the terminal at the same line', read: rows, until: (shown) => shown.join('\n') === before.join('\n'), pollCountMax: 600 });
  // Printed while the terminal was gone, and printed before it went.
  await wheelTo('row 600', 2_000);
  await wheelTo('row 1', -2_000);

  const typed = path.join(root, 'typed');
  await type(`: > '${typed}'`);
  await waitFor({ what: 'the shell to take what is typed', read: () => fs.existsSync(typed), until: (there) => there });

  // The server has all of it as data, and knows where the screen stands.
  const kept: unknown = await page.evaluate(`(async () => {
    const id = ${JSON.stringify(`${site}:term-1`)};
    let text = '';
    let page = await window.avb.readTerminal({ id, from: 0 });
    for (; page.ok; page = await window.avb.readTerminal({ id, from: page.next })) {
      text += page.data;
      if (page.next === page.end) break;
    }
    return { rows: ['row 1', 'row 600'].filter((row) => text.includes(row + String.fromCharCode(13))), state: await window.avb.terminalState({ id }) };
  })()`);
  assert.ok(typeof kept === 'object' && kept !== null && 'rows' in kept && 'state' in kept);
  assert.deepEqual(kept.rows, ['row 1', 'row 600']);
  assert.ok(typeof kept.state === 'object' && kept.state !== null && 'alternate' in kept.state);
  assert.equal(kept.state.alternate, false);

  // A page that replaces this one finds the same shell with its lines, and types into it.
  await page.evaluate(`(window.suiteOld = true, location.reload(), true)`);
  await until('the page is new', `window.suiteOld === undefined && (${PROJECT_OPEN})`);
  await page.evaluate(`(${DOCK_BUTTON}.click(), true)`);
  await until('the terminal is back', `document.querySelector('.term-host .xterm') !== null`);
  await waitFor({ what: 'the last rows on the new page', read: rows, until: (shown) => shown.includes('row 600'), pollCountMax: 600 });
  const again = path.join(root, 'again');
  await type(`: > '${again}'`);
  await waitFor({ what: 'the same shell to take what is typed', read: () => fs.existsSync(again), until: (there) => there });
  await webstudio.close();
});
