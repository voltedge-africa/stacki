// What the app used hidden Electron windows for, on a browser that is already on the computer: the picture of a
// project on the start screen (electron/project/thumbs.ts) and the measurements of the Audits panel
// (electron/handlers/auditMeasure.ts). Without such a browser the answer is `no-browser`, and the caller shows a plain
// card or says that audits need one.
//
// One browser at a time. Each takes some 300 MB, and both callers can wait for a turn.
import os from 'node:os';
import { record } from '../../../shared/core/boundary';
import { err, type Result } from '../../../shared/core/result';
import { MEASUREMENT_LIMITS } from '../../../shared/page/auditPerformance';
import { findBrowser, type BrowserHost, type FoundBrowser } from './browserFinder';
import { withHeadlessPage, type BrowserFailure, type HeadlessPage, type Viewport } from './headlessBrowser';

type CaptureFailure = BrowserFailure | { readonly kind: 'no-browser'; readonly looked: readonly string[] };

interface PictureRequest {
  readonly url: string;
  /** The picture's width; the page is laid out at 1440 pixels whatever this is. */
  readonly imageWidth: number;
}

interface MeasureRequest {
  readonly url: string;
  /** Run in the page before its own scripts, to watch what is not kept for later (long tasks). */
  readonly atStart?: string;
  /** An expression evaluated once the page has settled; its value is `report`. */
  readonly report: string;
}

/** What the page's own performance observers saw, from before its first script. */
interface PagePaint {
  /** Undefined when the page painted nothing to measure. */
  readonly lcpMs: number | undefined;
  /** Every shift that followed no input, added up, as the Audits panel has counted it so far. */
  readonly cls: number;
  /** What each long task took beyond 50 ms, added up. */
  readonly blockingMs: number;
}

interface PageMeasurement {
  readonly paint: PagePaint;
  /** As the page gave it: the caller parses it. */
  readonly report: unknown;
}

export interface HeadlessCapture {
  /** Looked up again at every call: the person may have installed one since. */
  readonly browser: () => Result<FoundBrowser, { readonly looked: readonly string[] }>;
  /** The top of a page as a PNG. */
  readonly picture: (request: PictureRequest) => Promise<Result<Buffer, CaptureFailure>>;
  readonly measure: (request: MeasureRequest) => Promise<Result<PageMeasurement, CaptureFailure>>;
}

export interface CaptureTimes {
  readonly loadMs: number;
  /**
   * After the load, for fonts, poster frames and entrance animations: a headline that comes in letter by letter is
   * halfway there at a second. A page that never settles still has its picture taken.
   */
  readonly pictureSettleMs: number;
  readonly measureSettleMs: number;
  /** For everything, the browser's start included. */
  readonly totalMs: number;
}

const TIMES: CaptureTimes = { loadMs: 15_000, pictureSettleMs: 1_800, measureSettleMs: 2_500, totalMs: MEASUREMENT_LIMITS.pageMsMax };

const PICTURE_VIEWPORT: Viewport = { width: 1_440, height: 900 };
const MEASURE_VIEWPORT: Viewport = { width: 1_366, height: 900 };
/** For a step that only makes the picture better: a page that will not do it in this time is pictured without. */
const STEP_MS = 3_000;

const thisComputer = (): BrowserHost => ({
  platform: process.platform,
  environment: process.env,
  homeDirectory: os.homedir(),
  temporaryDirectory: os.tmpdir(),
});

export function createHeadlessCapture(options: { readonly host?: BrowserHost; readonly times?: CaptureTimes } = {}): HeadlessCapture {
  const times = options.times ?? TIMES;
  const browser: HeadlessCapture['browser'] = () => findBrowser(options.host ?? thisComputer());
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <Value>(viewport: Viewport, visit: (page: HeadlessPage) => Promise<Value>): Promise<Result<Value, CaptureFailure>> => {
    const work = turn.then(async (): Promise<Result<Value, CaptureFailure>> => {
      const found = browser();
      return found.ok
        ? withHeadlessPage({ browser: found.value, viewport, timeoutMs: times.totalMs }, visit)
        : err({ kind: 'no-browser', looked: found.error.looked });
    });
    turn = work.catch(() => undefined);
    return work;
  };
  return {
    browser,
    picture: (request) => inTurn(PICTURE_VIEWPORT, (page) => takePicture(page, request, times)),
    measure: (request) => inTurn(MEASURE_VIEWPORT, (page) => measurePage(page, request, times)),
  };
}

const wait = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

// A step the picture can do without: its failure, or its taking too long, is let go.
async function tryStep(step: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, STEP_MS);
  });
  await Promise.race([step.catch(() => undefined), late]);
  clearTimeout(timer);
}

async function takePicture(page: HeadlessPage, request: PictureRequest, times: CaptureTimes): Promise<Buffer> {
  await page.load(request.url, { timeoutMs: times.loadMs });
  await tryStep(page.evaluate('document.fonts.ready.then(() => true)'));
  await wait(times.pictureSettleMs);
  // The top of the page, wherever a fragment in the address or a script has scrolled to; at once, for a page that
  // scrolls smoothly; and drawn, since a scroll is only on the screen two frames later.
  await tryStep(
    page.evaluate(`new Promise((done) => {
      document.documentElement.style.scrollBehavior = 'auto';
      window.scrollTo(0, 0);
      requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
    })`),
  );
  return page.picture({ width: request.imageWidth });
}

/** Where the observers keep their sums. Not enumerable, so a page that lists its globals does not meet it. */
const PAINT_PROPERTY = '__webstudioPaint';

const OBSERVE_PAINT = `(() => {
  const seen = { cls: 0, blockingMs: 0 };
  Object.defineProperty(window, '${PAINT_PROPERTY}', { value: seen });
  const observe = (type, take) => {
    try { new PerformanceObserver((list) => list.getEntries().forEach(take)).observe({ type, buffered: true }); } catch {}
  };
  observe('largest-contentful-paint', (entry) => { seen.lcpMs = entry.startTime; });
  observe('layout-shift', (entry) => { if (!entry.hadRecentInput) seen.cls += entry.value; });
  observe('longtask', (entry) => { seen.blockingMs += Math.max(0, entry.duration - 50); });
})()`;

async function measurePage(page: HeadlessPage, request: MeasureRequest, times: CaptureTimes): Promise<PageMeasurement> {
  await page.runAtStart(OBSERVE_PAINT);
  if (request.atStart !== undefined) {
    await page.runAtStart(request.atStart);
  }
  await page.load(request.url, { timeoutMs: times.loadMs });
  await wait(times.measureSettleMs);
  const report = await page.evaluate(request.report);
  return { paint: parsePaint(await page.evaluate(`window.${PAINT_PROPERTY}`)), report };
}

// From the page, whose own scripts could have changed it.
function parsePaint(input: unknown): PagePaint {
  const source = record(input);
  const amount = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
  return { lcpMs: amount(source['lcpMs']), cls: amount(source['cls']) ?? 0, blockingMs: amount(source['blockingMs']) ?? 0 };
}
