// Goal: a draft the server's copy replaced can never trap a browser. A draft with nothing unsaved heals on its own; a draft with
// unsaved edits asks, in the app's own dialog, and both answers ("Keep my changes", "Load the latest") end the conflict for good,
// across reloads, without anyone deleting IndexedDB by hand.
// Method: a real Studio server over a disposable project, opened in Playwright's headless Chromium (or CHROME_PATH) with a
// persistent, temporary profile so IndexedDB survives reloads. The server's draft is replaced the way it happens in production: the server
// stops, its stored drafts are deleted and the page's file changes, and it starts again with a new document identity. Unsaved edits
// are typed in the code view while the browser's outgoing updates are dropped on the socket, so the server never confirms them and
// only IndexedDB holds them. Every step waits on what the page shows (status, dialog, editor text) or on the
// file on disk, never on a fixed pause.
//
//   npx tsx test/draftIdentity.browser.ts
//
// Screenshots go to test-results/draft-identity/.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { browserPath } from './browserPath';
import { startStyleFixture } from './stylePanelFixture';

const PAGE_FILE = 'src/pages/index.astro';
const SCREENSHOTS = path.resolve('test-results/draft-identity');
// A walk over the fixture's own state folder; ten times above anything it holds, only so a broken folder cannot loop.
const STATE_ENTRIES_MAX = 10_000;
const fixture = await startStyleFixture({ page: '<main><h1>First version</h1></main>' });
const profile = await mkdtemp(path.join(tmpdir(), 'webstudio-draft-identity-'));
await mkdir(SCREENSHOTS, { recursive: true });
const context = await chromium.launchPersistentContext(profile, { executablePath: browserPath(), headless: true, viewport: { width: 1440, height: 1000 } });
// While true, the browser's edits never reach the server: they stay unsaved, held only in IndexedDB.
let dropUpdates = false;
await context.routeWebSocket('**/studio/sync?**', (socket) => {
  const server = socket.connectToServer();
  socket.onMessage((message) => {
    if (dropUpdates && String(message).includes('"type":"update"')) {
      return;
    }
    server.send(message);
  });
});
try {
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(30_000);
  // Loaded after the socket route, which applies to pages loaded after it.
  await page.goto(fixture.url);
  await page.waitForURL(/\/studio/);
  await saved(page);

  // 1. Nothing unsaved: the browser's draft matches what the server last confirmed. Before the fix this reload read "Draft replaced"
  // forever; now the draft heals and the server's new copy opens.
  await replaceServerDraft('<main><h1>Server rewrote this</h1></main>');
  await page.reload();
  await saved(page);
  assert.ok((await codeText(page)).includes('Server rewrote this'));
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'A draft with nothing unsaved is not asked about');

  // 2. Unsaved edits, kept: the dialog asks, and "Keep my changes" saves them on top of the server's copy.
  await editWhileServerIsDown(page, 'Kept edit', '<main><h1>Server version two</h1></main>');
  await page.reload();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText('This page changed on the server').waitFor();
  await capture('dialog.png', page);
  // The status menu holds the same ways out once the dialog is put off.
  await dialog.getByRole('button', { name: 'Decide later' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.save-state').innerText(), 'Draft replaced');
  await page.locator('.save-state-button').click();
  const menu = page.getByRole('menu', { name: 'What needs attention' });
  await menu.getByRole('menuitem', { name: 'Load the latest' }).waitFor();
  await capture('menu.png', page);
  await menu.getByRole('menuitem', { name: 'Keep my changes' }).click();
  await saved(page);
  await waitForDisk((source) => source.includes('Kept edit'));
  await page.reload();
  await saved(page);
  assert.ok((await codeText(page)).includes('Kept edit'), 'A kept draft survives the next reload');
  assert.equal(await page.getByRole('alertdialog').count(), 0, 'A resolved conflict is not asked about again');

  // 3. Unsaved edits, discarded: "Load the latest" opens the server's copy, and the conflict is gone for good.
  await editWhileServerIsDown(page, 'Discarded edit', '<main><h1>Server version three</h1></main>');
  await page.reload();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /Load the latest/ })
    .click();
  await saved(page);
  assert.ok((await codeText(page)).includes('Server version three'));
  assert.ok(!(await codeText(page)).includes('Discarded edit'));
  await page.reload();
  await saved(page);
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.ok(!(await readFile(path.join(fixture.root, PAGE_FILE), 'utf8')).includes('Discarded edit'));
  await capture('healed.png', page);
  console.log('A replaced draft heals on its own when nothing is unsaved, and both answers end a real conflict across reloads.');
} catch (error: unknown) {
  await capture('failure.png');
  throw error;
} finally {
  await context.close();
  await fixture.stop();
  await rm(profile, { recursive: true, force: true });
}

/** Writes what the page shows, once its opening animations have finished and one frame has painted. */
async function capture(name: string, page?: Page) {
  const shown = page ?? context.pages()[0];
  if (shown === undefined) {
    return;
  }
  await shown.evaluate(async () => {
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await writeFile(path.join(SCREENSHOTS, name), await shown.screenshot());
}

async function saved(page: Page) {
  await page
    .locator('.save-state')
    .filter({ hasText: /^Saved$/ })
    .waitFor();
}

async function codeText(page: Page): Promise<string> {
  const code = page.locator('.studio-code-panel .cm-content');
  if ((await code.count()) === 0) {
    await page.getByRole('button', { name: 'Code', exact: true }).click();
  }
  await code.waitFor();
  return code.innerText();
}

/** Types an edit the server never receives, then replaces the server's draft with a new file. */
async function editWhileServerIsDown(page: Page, edit: string, serverSource: string) {
  await codeText(page);
  dropUpdates = true;
  await page.locator('.studio-code-panel .cm-content').click();
  // Plain text inside the heading: every keystroke leaves the page valid, which the editor requires of each edit.
  await page.keyboard.press('ControlOrMeta+Home');
  for (let step = 0; step < '<main><h1>'.length; step++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.type(`${edit} `);

  await page.locator('.studio-code-panel .cm-content').filter({ hasText: edit }).waitFor();
  await page
    .locator('.save-state')
    .filter({ hasNotText: /^Saved$/ })
    .waitFor();
  assert.ok(!(await readFile(path.join(fixture.root, PAGE_FILE), 'utf8')).includes(edit), 'The edit never reached the server');
  await replaceServerDraft(serverSource);
  dropUpdates = false;
}

async function replaceServerDraft(serverSource: string) {
  await fixture.restart(async (root) => {
    await deleteServerDrafts(root);
    await writeFile(path.join(root, PAGE_FILE), serverSource);
  });
}

/** Deletes every stored draft (`*.bin`) under the server's state folder, so it starts the page with a new identity. */
async function deleteServerDrafts(root: string) {
  const entries = await readdir(path.join(root, '.webstudio/studio/state'), { recursive: true, withFileTypes: true });
  assert.ok(entries.length < STATE_ENTRIES_MAX);
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.bin')) {
      await rm(path.join(entry.parentPath, entry.name), { force: true });
    }
  }
}

/** Polls the page's file once per write the server could make (bounded), until it reads as expected. */
async function waitForDisk(expected: (source: string) => boolean) {
  const deadline = performance.now() + 20_000;
  for (let attempt = 0; attempt < 2_000; attempt++) {
    const source = await readFile(path.join(fixture.root, PAGE_FILE), 'utf8');
    if (expected(source)) {
      return;
    }
    if (performance.now() >= deadline) {
      break;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('The page file never held the expected source');
}
