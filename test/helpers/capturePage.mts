// Screenshots from an Electron probe's hidden window, past the compositor's transient refusal.
//
// Why: `webContents.capturePage` asks the compositor for a copy of the last frame it drew. A hidden or offscreen
// window draws only when something changes, and on a loaded runner the copy is sometimes refused with
// `UnknownVizError` even after the page has settled (Ubuntu CI, release 0.1.91; macOS CI, run 47043071168, where
// one refused screenshot stopped richToolbarChromium's whole probe). Desktop's own thumbnails retry that error
// (electron/project/thumbs.ts); a probe does the same here: it asks the page for a fresh frame (an offscreen
// window is invalidated, then two animation frames pass) and copies again. Only that error is retried, at most
// CAPTURE_LIMITS.attemptsMax times in all; any other error, or the last refusal, is thrown as it came.

export const CAPTURE_LIMITS = Object.freeze({
  // Three attempts: the product's one retry has held for every cold capture seen; a third covers a frame that was
  // itself still in flight when the retry asked for it.
  attemptsMax: 3,
});

export const TRANSIENT_CAPTURE_ERROR = 'UnknownVizError';

export const isTransientCaptureError = (error: unknown): boolean => String(messageOf(error)).includes(TRANSIENT_CAPTURE_ERROR);

/**
 * What a capture needs of an Electron webContents; a stand-in in a test provides the same. Method syntax on purpose:
 * Electron's own `capturePage(rect?, options?)` takes narrower arguments than these and must still fit.
 */
export interface CaptureContents<Image> {
  capturePage(...args: readonly unknown[]): Promise<Image>;
  executeJavaScript(code: string): Promise<unknown>;
  isOffscreen?(): boolean;
  invalidate?(): void;
}

// The message of anything thrown that has one (an Error, or a stand-in's `{ message }`), else the thrown value itself.
function messageOf(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'message' in error && error.message !== undefined) {
    return error.message;
  }
  return error;
}

/** Waits until the page has drawn a new frame: invalidated when it renders offscreen, then two animation frames. */
export async function freshFrame(contents: Omit<CaptureContents<unknown>, 'capturePage'>): Promise<void> {
  if (typeof contents.isOffscreen === 'function' && contents.isOffscreen()) {
    contents.invalidate?.();
  }
  await contents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

/** `contents.capturePage(...args)`, retried on the compositor's transient refusal; a stand-in contents replays it in a test. */
export async function capturePageRetrying<Image>(contents: CaptureContents<Image>, ...args: readonly unknown[]): Promise<Image> {
  // A JavaScript caller (a probe's generated code) can still pass anything; the check stays for it.
  const given: unknown = contents;
  if (given === null || typeof given !== 'object' || typeof contents.capturePage !== 'function') {
    throw new Error('Assertion failed: capturePageRetrying needs a webContents');
  }
  let refusal: unknown;
  for (let attempt = 1; attempt <= CAPTURE_LIMITS.attemptsMax; attempt += 1) {
    if (attempt > 1) {
      await freshFrame(contents);
    }
    try {
      return await contents.capturePage(...args);
    } catch (error: unknown) {
      if (!isTransientCaptureError(error)) {
        throw error;
      }
      refusal = error;
    }
  }
  throw refusal;
}
