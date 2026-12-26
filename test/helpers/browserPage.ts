// One page in a headless browser of the Chromium family for a suite to drive, on electron/host/node/headlessBrowser.ts
// (the server's own DevTools-protocol client; no Playwright). This is what launchWebstudio (webstudio.ts) and mountInBrowser
// stand on: real input events, the page's errors, the frames inside it, and a picture.
//
// Which browser: the one the server would use (browserFinder.ts; WEBSTUDIO_BROWSER names one). Where there is none the
// suite is skipped with the reason, except under WEBSTUDIO_REQUIRE_BROWSER=1 (the pre-push gate and CI set it), where
// it fails: a gate that cannot run its browser suites must not pass them.
//
// Errors: an exception the page did not catch, a rejected promise nobody handled and a `console.error` in the page's
// own documents are collected, with their text; `close` fails when there were any, unless the suite named them as
// expected. A frame of another origin (the canvas's site) is the site's business and is not collected.
import assert from 'node:assert/strict';
import os from 'node:os';
import type { TestContext } from 'vite-plus/test';
import { findBrowser, type FoundBrowser } from '#dist/electron/host/node/browserFinder.js';
import { withHeadlessPage, type HeadlessPage, type Viewport } from '#dist/electron/host/node/headlessBrowser.js';
import { toRecord } from '#dist/shared/core/record.js';
import { waitFor } from './waitFor.mts';

/** The variable that turns a missing browser from a skip into a failure. */
const REQUIRE_BROWSER_VARIABLE = 'WEBSTUDIO_REQUIRE_BROWSER';

const found = findBrowser({ platform: process.platform, environment: process.env, homeDirectory: os.homedir(), temporaryDirectory: os.tmpdir() });

/** This computer's browser, or why a suite cannot have one. */
function browserOrReason(): { readonly ok: true; readonly browser: FoundBrowser } | { readonly ok: false; readonly reason: string } {
  return found.ok
    ? { ok: true, browser: found.value }
    : { ok: false, reason: `no Chromium-family browser is installed (looked for ${found.error.looked.length} programs; WEBSTUDIO_BROWSER names one)` };
}

/** The browser for this test: skips it with the reason where there is none, or fails it under WEBSTUDIO_REQUIRE_BROWSER=1. */
export function requireBrowser(context: TestContext): FoundBrowser {
  const chosen = browserOrReason();
  if (chosen.ok) {
    return chosen.browser;
  }
  assert.notEqual(process.env[REQUIRE_BROWSER_VARIABLE], '1', `${REQUIRE_BROWSER_VARIABLE}=1, and ${chosen.reason}`);
  context.skip(chosen.reason);
  throw new Error('unreachable: context.skip throws');
}

/** A key as the DevTools protocol presses it. */
interface KeyPress {
  readonly key: string;
  /** The physical key, `KeyZ`; derived from a single letter or digit when absent. */
  readonly code?: string;
  readonly ctrl?: true;
  readonly meta?: true;
  readonly shift?: true;
  readonly alt?: true;
}

/** A document in the browser: the page itself, or a frame inside it. */
export interface BrowserDocument {
  /** An expression's value, awaited when it is a promise; it must survive JSON. Rejects with what the document threw. */
  readonly evaluate: (expression: string) => Promise<unknown>;
  /** Polls `expression` until it is `true`, and fails naming `what` when it never is. */
  readonly waitUntil: (what: string, expression: string, options?: { readonly pollCountMax?: number }) => Promise<void>;
}

export interface BrowserPage extends BrowserDocument {
  readonly raw: HeadlessPage;
  readonly load: (url: string, options?: { readonly timeoutMs?: number }) => Promise<void>;
  /** The middle of the first element `selector` matches, in the viewport's pixels. Fails when none does. */
  readonly centre: (selector: string) => Promise<{ readonly x: number; readonly y: number }>;
  readonly mouseMove: (x: number, y: number) => Promise<void>;
  readonly hover: (selector: string) => Promise<void>;
  /** A press and a release of the left button at the element's middle: a real click, which the page cannot tell from a person's. */
  readonly click: (selector: string) => Promise<void>;
  readonly press: (press: KeyPress) => Promise<void>;
  /** Text typed into whatever has the keyboard, as an input method gives it. */
  readonly type: (text: string) => Promise<void>;
  /** The document of the first frame whose origin `origin` is, once it has one. */
  readonly frame: (origin: string) => Promise<BrowserDocument>;
  /** What the viewport shows, as a PNG. */
  readonly screenshot: () => Promise<Buffer>;
  /** The page's errors so far, as text. */
  readonly errors: () => readonly string[];
}

export interface OpenedPage {
  readonly page: BrowserPage;
  /** Ends the browser. Fails when the page had errors other than `expected`. */
  readonly close: (options?: { readonly expectedErrors?: readonly RegExp[] }) => Promise<void>;
}

const LIMITS = {
  /** A suite's whole visit; the pool's own bound for a suite is the same (scripts/gate/testPool.ts). */
  visitMs: 10 * 60_000,
  /** A frame that has not appeared by now will not. */
  framePollCountMax: 600,
} as const satisfies Record<string, number>;

/** Starts a browser with one page; it is ended when `close` is called or the test finishes, whichever is first. */
export async function openBrowserPage(context: TestContext, options: { readonly viewport: Viewport }): Promise<OpenedPage> {
  const browser = requireBrowser(context);
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened: (page: HeadlessPage) => void = () => undefined;
  const ready = new Promise<HeadlessPage>((resolve) => {
    opened = resolve;
  });
  const visit = withHeadlessPage({ browser, viewport: options.viewport, timeoutMs: LIMITS.visitMs }, async (page) => {
    opened(page);
    await released;
  });
  // A browser that would not start ends the visit before the page is ever opened.
  const started = await Promise.race([ready.then((page) => ({ kind: 'page' as const, page })), visit.then((result) => ({ kind: 'ended' as const, result }))]);
  if (started.kind === 'ended') {
    assert.fail(
      started.result.ok
        ? 'the browser ended before its page opened'
        : `the browser did not start: ${started.result.error.kind}: ${started.result.error.detail}`,
    );
  }
  const page = await driver(started.page, options.viewport);
  let closed: Promise<void> | undefined = undefined;
  const close = (closeOptions: { readonly expectedErrors?: readonly RegExp[] } = {}): Promise<void> => {
    closed ??= (async () => {
      release();
      const result = await visit;
      assert.ok(result.ok, result.ok ? '' : `the browser failed: ${result.error.kind}: ${result.error.detail}`);
    })();
    return closed.then(() => {
      const unexpected = page.errors().filter((error) => !(closeOptions.expectedErrors ?? []).some((pattern) => pattern.test(error)));
      assert.deepEqual(unexpected, [], 'the page had errors');
    });
  };
  // A suite that failed before its own close still ends the browser; its errors are then the failure's business.
  context.onTestFinished(async () => {
    release();
    await visit;
  });
  return { page, close };
}

interface FrameContext {
  readonly session: string;
  readonly contextId: number;
  readonly frameId: string;
}

async function driver(raw: HeadlessPage, viewport: Viewport): Promise<BrowserPage> {
  const { protocol } = raw;
  const errors: string[] = [];
  // The default world of every document the page holds, its own and its frames', newest last.
  const contexts: FrameContext[] = [];
  let mainFrame: string | undefined = undefined;
  const ownContext = (session: string | undefined, contextId: unknown): boolean =>
    session === protocol.session && contexts.some((known) => known.session === session && known.contextId === contextId && known.frameId === mainFrame);
  protocol.onEvent(({ method, session, parameters }) => {
    if (session === undefined) {
      return;
    }
    if (method === 'Runtime.executionContextCreated') {
      const created = toRecord(parameters['context']);
      const auxiliary = toRecord(created?.['auxData']);
      if (typeof created?.['id'] === 'number' && auxiliary?.['isDefault'] === true && typeof auxiliary['frameId'] === 'string') {
        contexts.push({ session, contextId: created['id'], frameId: auxiliary['frameId'] });
      }
    } else if (method === 'Runtime.executionContextDestroyed') {
      removeWhere(contexts, (known) => known.session === session && known.contextId === parameters['executionContextId']);
    } else if (method === 'Runtime.executionContextsCleared') {
      removeWhere(contexts, (known) => known.session === session);
    } else if (method === 'Target.attachedToTarget') {
      // A frame of another site, in a process of its own: its documents are reached through its own session.
      const attached = parameters['sessionId'];
      if (typeof attached === 'string') {
        protocol.send('Runtime.enable', {}, attached).catch(() => undefined);
      }
    } else if (method === 'Target.detachedFromTarget') {
      removeWhere(contexts, (known) => known.session === parameters['sessionId']);
    } else if (method === 'Runtime.exceptionThrown' && ownContext(session, toRecord(parameters['exceptionDetails'])?.['executionContextId'])) {
      errors.push(exceptionText(toRecord(parameters['exceptionDetails'])));
    } else if (method === 'Runtime.consoleAPICalled' && parameters['type'] === 'error' && ownContext(session, parameters['executionContextId'])) {
      errors.push(`console.error: ${consoleText(parameters['args'])}`);
    }
  });
  const { frameTree } = await protocol.send('Page.getFrameTree');
  const frameId = toRecord(toRecord(frameTree)?.['frame'])?.['id'];
  assert.ok(typeof frameId === 'string', 'the page has a main frame');
  mainFrame = frameId;
  await protocol.send('Runtime.enable');
  await protocol.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

  const evaluateIn = async (target: FrameContext | undefined, expression: string): Promise<unknown> => {
    const { result, exceptionDetails } = await protocol.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true, ...(target === undefined ? {} : { contextId: target.contextId }) },
      target?.session,
    );
    const thrown = toRecord(exceptionDetails);
    if (thrown !== undefined) {
      throw new Error(exceptionText(thrown));
    }
    return toRecord(result)?.['value'];
  };
  const documentOf = (evaluate: (expression: string) => Promise<unknown>): BrowserDocument => ({
    evaluate,
    waitUntil: async (what, expression, options) => {
      await waitFor({
        what,
        read: () => evaluate(expression).catch((error: unknown) => String(error)),
        until: (value) => value === true,
        ...(options?.pollCountMax === undefined ? {} : { pollCountMax: options.pollCountMax }),
      });
    },
  });
  const mouse = (type: string, x: number, y: number, extra: Readonly<Record<string, unknown>> = {}): Promise<unknown> =>
    protocol.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
  const page: BrowserPage = {
    raw,
    ...documentOf((expression) => raw.evaluate(expression)),
    load: (url, options) => raw.load(url, { timeoutMs: options?.timeoutMs ?? 30_000 }),
    centre: async (selector) => {
      const box = toRecord(
        await raw.evaluate(
          `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (element === null) return undefined; const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
        ),
      );
      assert.ok(typeof box?.['x'] === 'number' && typeof box['y'] === 'number', `the page has ${selector}`);
      return { x: Math.round(box['x']), y: Math.round(box['y']) };
    },
    mouseMove: async (x, y) => {
      await mouse('mouseMoved', x, y);
    },
    hover: async (selector) => {
      const at = await page.centre(selector);
      await mouse('mouseMoved', at.x, at.y);
    },
    click: async (selector) => {
      const at = await page.centre(selector);
      await mouse('mouseMoved', at.x, at.y);
      await mouse('mousePressed', at.x, at.y, { button: 'left', buttons: 1, clickCount: 1 });
      await mouse('mouseReleased', at.x, at.y, { button: 'left', buttons: 0, clickCount: 1 });
    },
    press: async (press) => {
      const modifiers = (press.alt ? 1 : 0) | (press.ctrl ? 2 : 0) | (press.meta ? 4 : 0) | (press.shift ? 8 : 0);
      const code = press.code ?? (/^[a-z]$/i.test(press.key) ? `Key${press.key.toUpperCase()}` : /^\d$/.test(press.key) ? `Digit${press.key}` : press.key);
      const base = { key: press.key, code, modifiers, windowsVirtualKeyCode: virtualKey(press.key) };
      // A printable key without a command modifier types its letter, as a keyboard does.
      const printable = press.key.length === 1 && !press.ctrl && !press.meta;
      await protocol.send('Input.dispatchKeyEvent', { type: printable ? 'keyDown' : 'rawKeyDown', ...base, ...(printable ? { text: press.key } : {}) });
      await protocol.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
    type: async (text) => {
      await protocol.send('Input.insertText', { text });
    },
    frame: async (origin) => {
      // The frame's document can be replaced (a reload, a navigation): it is looked up again for each expression.
      const lookup = async (): Promise<FrameContext | undefined> => {
        for (const candidate of [...contexts].reverse()) {
          if (candidate.frameId !== mainFrame && (await evaluateIn(candidate, 'location.origin').catch(() => undefined)) === origin) {
            return candidate;
          }
        }
        return undefined;
      };
      await waitFor({ what: `a frame of ${origin}`, read: lookup, until: (candidate) => candidate !== undefined, pollCountMax: LIMITS.framePollCountMax });
      return documentOf(async (expression) => {
        const target = await lookup();
        assert.ok(target !== undefined, `the frame of ${origin} is still there`);
        return evaluateIn(target, expression);
      });
    },
    screenshot: async () => {
      const { data } = await protocol.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...viewport, scale: 1 } });
      assert.ok(typeof data === 'string', 'a picture is sent as text');
      return Buffer.from(data, 'base64');
    },
    errors: () => [...errors],
  };
  return page;
}

/** Windows' key codes, which Chromium reads to tell keys apart: letters and digits are their capitals' codes. */
function virtualKey(key: string): number {
  const named: Readonly<Record<string, number>> = {
    Enter: 13,
    Escape: 27,
    Backspace: 8,
    Tab: 9,
    Delete: 46,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Home: 36,
    End: 35,
  };
  return named[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
}

function removeWhere<Item>(items: Item[], matches: (item: Item) => boolean): void {
  // From the end, so an index removed never moves one still to be looked at.
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && matches(item)) {
      items.splice(index, 1);
    }
  }
}

function exceptionText(details: Readonly<Record<string, unknown>> | undefined): string {
  const exception = toRecord(details?.['exception']);
  return String(exception?.['description'] ?? exception?.['value'] ?? details?.['text'] ?? 'an exception');
}

function consoleText(args: unknown): string {
  const values = Array.isArray(args) ? args : [];
  return values
    .map((value: unknown) => {
      const argument = toRecord(value);
      return String(argument?.['value'] ?? argument?.['description'] ?? argument?.['type'] ?? '');
    })
    .join(' ');
}
