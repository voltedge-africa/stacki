// Goal: nothing a terminal printed is out of a person's reach. Far more than its view draws is printed; scrolling up
// past the top of the view shows the older lines, down to the first, and scrolling down returns to the newest.
// Method: launchWebstudio with this computer's Chromium and a real shell; the wheel is turned as a person turns it.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';
import { waitFor, waitForSteady } from '../../helpers/waitFor.mts';

const posix = test.skipIf(process.platform === 'win32');
const DOCK_BUTTON = `document.querySelector('.titlebar button[aria-label*="erminal"]')`;
// What is on screen: the older output when it is laid over the view, else the view.
const ROWS = `[...(document.querySelector('.term-history') ?? document.querySelector('.term-host')).querySelectorAll('.xterm-rows > div')].map((row) => row.textContent.trimEnd())`;

posix('scrolling up reaches the first line printed, far past what the view draws, and back', async (context) => {
  const root = longTemporaryFolder('webstudio-terminal-history-');
  const site = makeSite(root);
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const { page, until, send } = editorPage(webstudio.page);
  await until('the project is open', PROJECT_OPEN);
  await page.evaluate(`(window.suiteTyped = '', window.avb.onTerminalData((given) => { window.suiteTyped = given.data; }), true)`);
  await page.evaluate(`(${DOCK_BUTTON}.click(), true)`);
  await until('the terminal is open', `document.querySelector('.term-host .xterm') !== null`);
  await waitForSteady({
    what: 'the prompt is there',
    read: () => page.evaluate('window.suiteTyped'),
    until: (typed) => typed !== '',
    steadyPollCount: 20,
    pollCountMax: 1_200,
  });
  await page.evaluate(`(document.querySelector('.term-host .xterm-helper-textarea').focus(), true)`);
  await send('Input.insertText', { text: `seq -f 'row %g' 1 30000` });
  for (const phase of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type: phase, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: phase === 'keyDown' ? '\r' : '' });
  }
  const rows = async (): Promise<readonly string[]> => {
    const read: unknown = await page.evaluate(ROWS);
    return Array.isArray(read) ? read.map(String) : [];
  };
  await waitFor({ what: 'the last row', read: rows, until: (shown) => shown.includes('row 30000'), pollCountMax: 1_200 });

  const wheelTo = async (row: string, deltaY: number): Promise<void> => {
    const read = async (): Promise<readonly string[]> => {
      const at: unknown = await page.evaluate(
        `(() => { const box = document.querySelector('.term-host').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
      );
      assert.ok(typeof at === 'object' && at !== null);
      // Many notches at a time: one moves a few rows.
      await Promise.all(Array.from({ length: 60 }, () => send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, deltaY, ...at })));
      return rows();
    };
    await waitFor({ what: `${row} on screen`, read, until: (shown) => shown.includes(row), pollCountMax: 2_000, pollIntervalMs: 10 });
  };
  await wheelTo('row 1', -2_000);
  await wheelTo('row 30000', 2_000);
  await until('the live view again', `document.querySelector('.term-history') === null`);
  await webstudio.close();
});
