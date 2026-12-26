// Pictures and measurements of a page in Electron: the page is loaded into a hidden window of its own
// (electron/project/thumbs.ts says why a project's picture is taken this way and what is kept of it;
// electron/handlers/auditMeasure.ts says what a measurement reads). Electron's `BrowserWindow` is passed in, so this
// module loads wherever the host is tested.
import type { BrowserWindow, NativeImage, WebContents } from 'electron';
import { ok, err, type Result } from '../../shared/core/result';
import { MEASUREMENT_LIMITS } from '../../shared/page/auditPerformance';
import { CANVAS_SCROLLBAR_CSS } from '../../shared/properties/canvasScrollbar';
import type { MeasureRequest, PageMeasure, PagePhotograph, PhotographRequest } from './platformHost';

/** The size a site is photographed at: a desktop's, which is what a site is designed for first. */
const PICTURE_VIEWPORT = { width: 1440, height: 900 } as const;
const MEASURE_VIEWPORT = { width: 1366, height: 900 } as const;
/** After the load, before a measurement is read: late images, fonts and layout shifts have happened by then. */
const MEASURE_SETTLE_MS = 2_500;

// Long enough for fonts, hero video posters and entrance animations to land —
// a hero whose headline animates in letter by letter is halfway through it at a
// second. Short enough that a project that never settles (a rotator, a marquee)
// still gets its picture taken.
const SETTLE_MS = 1800;
const LOAD_TIMEOUT = 15000;
const CAPTURE_TIMEOUT_MS = 3000;
const CAPTURE_RETRY_MS = 150;

interface Viewport {
  readonly width: number;
  readonly height: number;
}

// The window the page is rendered in. No preload, no node, nothing of the app:
// this is a browser showing a website, and it should behave like one — the page
// is the real page, not the marked-up one the canvas edits.
function makeWindow(Window: typeof BrowserWindow, viewport: Viewport): BrowserWindow {
  // The untyped original carried paintWhenInitiallyHidden inside
  // webPreferences; Electron reads that option from the window options, so
  // this placement is inert. Preserved exactly — changing when the page paints
  // is a behavior change, and thumbnails work as written.
  const webPreferences = {
    paintWhenInitiallyHidden: true,
    offscreen: false,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    backgroundThrottling: false,
    images: true,
  };
  return new Window({
    show: false,
    width: viewport.width,
    height: viewport.height,
    useContentSize: true,
    backgroundColor: '#ffffff',
    webPreferences,
  });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function captureImage(contents: WebContents, viewport: Viewport): Promise<Result<NativeImage, string>> {
  const first = await captureImageAttempt(contents, viewport);
  if (first.ok) {
    return first;
  }
  if (first.error !== 'UnknownVizError') {
    return first;
  }
  // A cold compositor can reject its first copy even after load and animation frames.
  // Retry only that transient error, once, without reloading or showing the window.
  await wait(CAPTURE_RETRY_MS);
  return captureImageAttempt(contents, viewport);
}

function captureImageAttempt(contents: WebContents, viewport: Viewport): Promise<Result<NativeImage, string>> {
  return within(
    contents.capturePage({ x: 0, y: 0, width: viewport.width, height: viewport.height }, { stayHidden: false, stayAwake: false }),
    CAPTURE_TIMEOUT_MS,
    'the page capture did not finish',
  ).then(ok, (error: unknown) => err(error instanceof Error ? error.message : String(error)));
}

/**
 * Renders the page in a hidden window and photographs the top of it, as a PNG `imageWidth` wide. Every failure
 * comes back as a value: a picture is never worth throwing over.
 */
export async function photographPage(Window: typeof BrowserWindow, { url, imageWidth }: PhotographRequest): Promise<PagePhotograph> {
  const viewport = PICTURE_VIEWPORT;
  let win: BrowserWindow | undefined = undefined;
  try {
    win = makeWindow(Window, viewport);
    // loadURL tracks the main frame, so a failed subframe cannot reject a
    // successful page. Race the load itself: awaiting it before the timeout
    // promise would leave a stalled navigation holding the capture queue.
    await within(win.loadURL(url), LOAD_TIMEOUT, 'the page did not finish loading');
    // The picture is the page at the viewport's whole width: on a computer that draws classic scrollbars the page's
    // own bar would be in it, and the page laid out beside it. As a user stylesheet, no rule of the page outranks it.
    await within(win.webContents.insertCSS(CANVAS_SCROLLBAR_CSS, { cssOrigin: 'user' }), 3000, 'the page did not take a stylesheet').catch(() => '');

    // Wait for the things that arrive after the load event and change what the
    // hero looks like, then put the page back at the top: a fragment in the
    // URL, a restored scroll position or a script's own scrollTo would
    // otherwise photograph the middle of the page — which is the bug this
    // replaces.
    await within(
      win.webContents.executeJavaScript(
        `(async () => {
           try { await document.fonts.ready; } catch {}
           window.scrollTo(0, 0);
           return document.title || '';
         })()`,
        true,
      ),
      3000,
      'fonts did not settle',
    ).catch(() => '');
    await wait(SETTLE_MS);

    // Back to the top, and stay there until it has been painted. Two things
    // make this more than one line: a page with smooth scrolling animates to
    // the top rather than jumping (so the capture catches it halfway), and a
    // scroll that has been applied has not necessarily been drawn — the
    // compositor paints on the next frame, and capturePage photographs
    // whatever is on screen now.
    await within(
      win.webContents.executeJavaScript(
        `new Promise((done) => {
           document.documentElement.style.scrollBehavior = 'auto';
           window.scrollTo(0, 0);
           requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
         })`,
        true,
      ),
      3000,
      'the page did not repaint',
    ).catch(() => {});
    await wait(150);

    const captured = await captureImage(win.webContents, viewport);
    if (!captured.ok) {
      return captured;
    }
    if (captured.value.isEmpty()) {
      // i18n-ignore: log detail for a failed thumbnail capture; the thumbnail simply stays missing.
      return { ok: false, error: 'the capture came back empty' };
    }
    return { ok: true, png: captured.value.resize({ width: imageWidth }).toPNG() };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || String(error) };
  } finally {
    try {
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    } catch {
      /* already gone */
    }
  }
}

/**
 * Measures one page in a hidden, sandboxed window with a session of its own (a cold cache, nothing shared with the
 * canvas). The window paints while hidden: LCP and layout shifts are only reported for a page that paints.
 */
export async function measurePage(Window: typeof BrowserWindow, request: MeasureRequest): Promise<PageMeasure> {
  const window = new Window({
    show: false,
    paintWhenInitiallyHidden: true,
    width: MEASURE_VIEWPORT.width,
    height: MEASURE_VIEWPORT.height,
    useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'webstudio-audit-measure' },
  });
  const timer = setTimeout(() => window.destroy(), MEASUREMENT_LIMITS.pageMsMax);
  try {
    window.webContents.once('dom-ready', () => {
      void window.webContents.executeJavaScript(request.atStart).catch(() => undefined);
    });
    await window.loadURL(request.url);
    await wait(MEASURE_SETTLE_MS);
    const measurement: unknown = await window.webContents.executeJavaScript(request.report, true);
    return { ok: true, measurement };
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    if (!window.isDestroyed()) {
      window.destroy();
    }
  }
}
