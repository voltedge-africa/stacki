// The real editor in a real browser, for the suites that prove what a browser's tab can do: the built headless server
// on a small site with a real Astro (Studio's install), and this computer's Chromium driven over its DevTools pipe
// (electron/host/node/headlessBrowser.ts). Skipped where no browser of the Chromium family is installed, or where the
// interface was never built.
//
// The page is driven by script. The canvas is another origin, which the page cannot reach into, so a small actor is
// put in every document before its own scripts: inside a frame it does what the page asks of it by message.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'vite-plus/test';
import { findBrowser, type BrowserHost } from '#dist/electron/host/node/browserFinder.js';
import { withHeadlessPage, type HeadlessPage } from '#dist/electron/host/node/headlessBrowser.js';
import { linkStudioModules } from './linkedStudioModules.ts';
import { startServeProcess, type ServeProcess } from './serveProcess.ts';
import { waitFor } from './waitFor.mts';

const here: BrowserHost = { platform: process.platform, environment: process.env, homeDirectory: os.homedir(), temporaryDirectory: os.tmpdir() };
const installed = findBrowser(here);
const built = fs.existsSync(path.resolve('dist/renderer/index.html')) && fs.existsSync(path.resolve('dist/electron/preload/frameScript.js'));

/** Whether the browser and the built interface are here: `test.runIf(hasBrowser)` is how a suite asks. */
export const hasBrowser = installed.ok && built;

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
export function makeSite(root: string, { folder = 'site', page = PAGE }: { readonly folder?: string; readonly page?: string } = {}): string {
  const site = path.join(root, folder);
  fs.mkdirSync(path.join(site, 'src', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(site, 'package.json'), JSON.stringify({ name: 'fixture-site', type: 'module', private: true, dependencies: { astro: '*' } }));
  fs.writeFileSync(path.join(site, 'astro.config.mjs'), "import { defineConfig } from 'astro/config';\nexport default defineConfig({});\n");
  fs.writeFileSync(path.join(site, 'src', 'pages', 'index.astro'), page);
  linkStudioModules(path.join(site, 'node_modules'));
  return site;
}

/** Looks at the state waited for, 50 ms apart: a minute, which covers a cold Astro. Fewer while a suite is being written. */
const POLLS_MAX = Number(process.env['STACKI_SUITE_POLLS'] ?? 1_200);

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
  // A click a person made (the browser's own event), which a suite sends through DevTools.
  window.addEventListener('click', (event) => {
    if (event.isTrusted) {
      window.parent.postMessage({ suiteAnswer: { id: 'clicked' } }, '*');
    }
  }, true);
  window.addEventListener('message', (event) => {
    const ask = event.data !== null && typeof event.data === 'object' ? event.data.suiteAsk : undefined;
    if (ask === undefined) {
      return;
    }
    if (ask.kind === 'click') {
      const element = document.querySelector(ask.selector);
      if (element === null) {
        return;
      }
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

/** The canvas's frame, as an expression in the page. */
export const CANVAS = `document.querySelector('iframe[title="Site preview"]')`;
/** The rows of the Navigator that are selected, by their text. */
export const SELECTED_ROWS = `[...document.querySelectorAll('.structure-node.selected .label')].map((label) => label.textContent.trim())`;

export interface EditorPage {
  readonly page: HeadlessPage;
  /** Waits until `expression`, evaluated in the page, is true. */
  readonly until: (what: string, expression: string) => Promise<void>;
  /** Waits until `expression` is a text that is not empty, and answers it. */
  readonly text: (what: string, expression: string) => Promise<string>;
  /** Asks the canvas's document to do something (the actor). */
  readonly askCanvas: (ask: Readonly<Record<string, unknown>>) => Promise<void>;
}

/** Drives one page of a browser of its own at `address`. The limit covers a cold Astro on a loaded runner. */
export async function inBrowser<Value>(address: string, visit: (editor: EditorPage) => Promise<Value>): Promise<Value> {
  assert.ok(installed.ok);
  const visited = await withHeadlessPage({ browser: installed.value, viewport: { width: 1500, height: 900 }, timeoutMs: 150_000 }, async (page) => {
    await page.runAtStart(ACTOR);
    await page.load(address, { timeoutMs: 30_000 });
    return visit(driverOf(page));
  });
  if (!visited.ok) {
    assert.fail(`${visited.error.kind}: ${visited.error.detail}`);
  }
  return visited.value;
}

function driverOf(page: HeadlessPage): EditorPage {
  // A page that starts over while it is being asked has no answer yet: the next look asks the new one.
  const look = (expression: string): Promise<unknown> =>
    page.evaluate(expression).catch((error: unknown) => {
      if (error instanceof Error && /navigated or closed|context was destroyed|Cannot find context/.test(error.message)) {
        return undefined;
      }
      throw error;
    });
  return {
    page,
    until: async (what, expression) => {
      await waitFor({ what, read: () => look(expression), until: (value) => value === true, pollCountMax: POLLS_MAX });
    },
    text: async (what, expression) =>
      String(await waitFor({ what, read: () => look(expression), until: (value) => typeof value === 'string' && value !== '', pollCountMax: POLLS_MAX })),
    askCanvas: async (ask) => {
      await page.evaluate(`(${CANVAS}.contentWindow.postMessage({ suiteAsk: ${JSON.stringify(ask)} }, '*'), true)`);
    },
  };
}

/** The server on `project`, with its own data under `root`. */
export function serveEditor(context: TestContext, place: { readonly root: string; readonly project?: string }): Promise<ServeProcess> {
  return startServeProcess(context, place);
}

/** The project is open and its page's tree is in the Navigator. */
export const PROJECT_OPEN = `['html', 'head', 'body'].every((tag) => [...document.querySelectorAll('.structure-node .label')].some((label) => label.textContent.trim() === tag))`;
