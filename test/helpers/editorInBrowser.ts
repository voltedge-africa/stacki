// The editor on a small site, for the suites that prove what a browser's tab can do: a site with a real Astro (Studio's
// install), and the looks and presses those suites share, over the page launchWebstudio opens (webstudio.ts).
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserDocument, BrowserPage, Webstudio } from './webstudio.ts';
import { linkStudioModules } from './linkedStudioModules.ts';
import { waitFor } from './waitFor.mts';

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

/** The size every one of these suites looks at the editor in. */
export const EDITOR_VIEWPORT = { width: 1500, height: 900 } as const;

/** Looks at the state waited for, 50 ms apart: a minute, which covers a cold Astro. Fewer while a suite is being written. */
const POLLS_MAX = Number(process.env['WEBSTUDIO_SUITE_POLLS'] ?? 1_200);

/** The canvas's frame, as an expression in the page. */
export const CANVAS = `document.querySelector('iframe[title="Site preview"]')`;
/** The rows of the Navigator that are selected, by their text. */
export const SELECTED_ROWS = `[...document.querySelectorAll('.structure-node.selected .label')].map((label) => label.textContent.trim())`;
/** The project is open and its page's tree is in the Navigator. */
export const PROJECT_OPEN = `['html', 'head', 'body'].every((tag) => [...document.querySelectorAll('.structure-node .label')].some((label) => label.textContent.trim() === tag))`;

export interface EditorPage {
  readonly page: BrowserPage;
  /** A command of the DevTools protocol, on this page: a press or a drop as the browser itself delivers one. */
  readonly send: (method: string, parameters: Readonly<Record<string, unknown>>) => Promise<unknown>;
  /** Waits until `expression`, evaluated in the page, is true. A page that starts over meanwhile is looked at again. */
  readonly until: (what: string, expression: string) => Promise<void>;
  /** Waits until `expression` is a text that is not empty, and answers it. */
  readonly text: (what: string, expression: string) => Promise<string>;
}

export function editorPage(page: BrowserPage): EditorPage {
  return {
    page,
    send: (method, parameters) => page.raw.protocol.send(method, parameters),
    until: (what, expression) => page.waitUntil(what, expression, { pollCountMax: POLLS_MAX }),
    text: async (what, expression) =>
      String(
        await waitFor({
          what,
          read: () => page.evaluate(expression).catch(() => undefined),
          until: (value) => typeof value === 'string' && value !== '',
          pollCountMax: POLLS_MAX,
        }),
      ),
  };
}

/** A whole click on an element, as the canvas's own script hears one. */
function clickOf(selector: string): string {
  return `(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (element === null) { return false; }
    const box = element.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, composed: true, button: 0, view: window };
    element.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1, isPrimary: true, buttons: 1 }));
    element.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    element.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, isPrimary: true }));
    element.dispatchEvent(new MouseEvent('mouseup', at));
    element.dispatchEvent(new MouseEvent('click', at));
    return true;
  })()`;
}

/**
 * Clicks an element on the canvas until the Navigator says what `selected` asks for. More than once, since the site may
 * be drawn before the canvas takes clicks, and selecting what is selected changes nothing. Answers the canvas's document.
 */
export async function selectOnCanvas(webstudio: Webstudio, selector: string, selected: string): Promise<BrowserDocument> {
  const canvas = await webstudio.frame();
  await waitFor({
    what: `${selector} is selected on the canvas`,
    read: async () => {
      await canvas.evaluate(clickOf(selector)).catch(() => undefined);
      return webstudio.page.evaluate(selected).catch(() => undefined);
    },
    until: (value) => value === true,
    pollCountMax: POLLS_MAX,
  });
  return canvas;
}

/** The heading every site here has is what is selected. */
export const HEADLINE_SELECTED = `${SELECTED_ROWS}.includes('.headline')`;
