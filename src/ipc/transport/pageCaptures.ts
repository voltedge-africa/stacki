// Pictures of the page, in a browser's tab: AI screenshots (`ai:screenshot`), short recordings (`ai:record`) and an
// app's `canvas.snapshot` (`apps:canvasSnapshot`). Electron photographs its window; no browser lets a page do that. So
// the page draws itself (shared/drawing/documentPicture.ts), asks the frame script in the canvas for the canvas's part
// (shared/drawing/framePicture.ts), and answers the three channels here, without the server.
//
// The encoding, the sizes and the recorder are the ones main uses, over a canvas in place of Electron's image, so the
// answers are the same shapes within the same bounds. An app's panel draws itself the same way
// (electron/preload/appFrameScript.ts). What a drawing cannot show is listed in documentPicture.ts.
import type { Result } from '../../../shared/core/result';
import { whenPageIsBack } from '../../lib/pageIdle';
import { drawDocument, type PictureRegion } from '../../../shared/drawing/documentPicture';
import { askFrameForPicture } from '../../../shared/drawing/framePicture';
import { createPictureAssets } from '../../../shared/drawing/pictureAssets';
import type { AiFailure, RecordReply, ScreenshotReply } from '../../../shared/ipc/aiChat';
import { snapshotPNG } from '../../../shared/ipc/canvasSnapshot';
import type { IpcResults } from '../../../shared/ipc/ipcResults';
import { parseIpcPayload } from '../../../shared/ipc/ipcPayloads';
import { captureScreenshot, type EncodedBytes, type ScreenshotImage } from '../../../shared/ipc/screenshotCapture';
import { ScreenRecorder } from '../../../shared/ipc/screenRecorder';
import { appsFailure } from '../../../shared/properties/apps';

const assets = createPictureAssets(async () => undefined);

const recorder = new ScreenRecorder({
  now: () => performance.now(),
  setTimer: (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    return { cancel: () => clearTimeout(timer) };
  },
});

export function screenshot(payload: unknown): Promise<Result<ScreenshotReply, AiFailure>> {
  const { rect } = parseIpcPayload('ai:screenshot', payload);
  return captureScreenshot({ capturePage: photograph }, rect);
}

export function record(payload: unknown): Promise<Result<RecordReply, AiFailure>> {
  const { action } = parseIpcPayload('ai:record', payload);
  return recorder.act(action, { capture: photograph, visible: () => document.visibilityState === 'visible' });
}

export async function canvasSnapshot(payload: unknown): Promise<IpcResults['apps:canvasSnapshot']> {
  const { rect, widthMax } = parseIpcPayload('apps:canvasSnapshot', payload);
  try {
    return { ok: true, value: snapshotPNG(await photograph(rect), widthMax) };
  } catch (error: unknown) {
    return { ok: false, ...appsFailure(error) };
  }
}

/** `region` of the window as it looks now, in the screen's own pixels. */
async function photograph(region: PictureRegion): Promise<ScreenshotImage> {
  // A resting page has let its canvas go: the picture is of the page a person would see, so it comes back first.
  await whenPageIsBack();
  const scale = window.devicePixelRatio;
  const canvas = await drawDocument(document, {
    region,
    scale,
    assets,
    frame: async (frame, shown) => (frame.contentWindow === null ? undefined : askFrameForPicture(frame.contentWindow, { region: shown, scale })),
  });
  return new CanvasImage(canvas);
}

/** A canvas as the encoders take an image. */
class CanvasImage implements ScreenshotImage {
  constructor(private readonly canvas: HTMLCanvasElement) {}

  isEmpty(): boolean {
    return this.canvas.width === 0 || this.canvas.height === 0;
  }

  getSize(): { readonly width: number; readonly height: number } {
    return { width: this.canvas.width, height: this.canvas.height };
  }

  resize({ width, height }: { readonly width: number; readonly height: number }): ScreenshotImage {
    const smaller = document.createElement('canvas');
    smaller.width = width;
    smaller.height = height;
    const context = smaller.getContext('2d');
    if (context === null) {
      throw new Error('This browser has no canvas to draw on.');
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(this.canvas, 0, 0, width, height);
    return new CanvasImage(smaller);
  }

  toPNG(): EncodedBytes {
    return encoded(this.canvas.toDataURL('image/png'));
  }

  toJPEG(quality: number): EncodedBytes {
    return encoded(this.canvas.toDataURL('image/jpeg', quality / 100));
  }
}

/** A `data:` address's bytes: their base64 text, and how many they are (three for every four characters). */
function encoded(address: string): EncodedBytes {
  const base64 = address.slice(address.indexOf(',') + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { length: (base64.length / 4) * 3 - padding, toString: () => base64 };
}
