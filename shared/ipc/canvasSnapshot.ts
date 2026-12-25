// `canvas.snapshot`'s answer (docs/apps.md): one element's picture as a PNG data URL an app can keep in its storage.
// Main makes it from a photograph of Electron's window, a page in a browser from its own drawing.
import { assert } from '../core/assert';
import type { ScreenshotImage } from './screenshotCapture';

/** The bound on the PNG (APP_RPC_LIMITS.snapshotBytesMax), and the narrowest it shrinks to meet it. */
const SNAPSHOT_BYTES_MAX = 200 * 1024;
const SNAPSHOT_WIDTH_MIN = 16;
/** Halvings tried to meet the byte bound: 800 pixels wide halves to 16 within six. */
const SNAPSHOT_SHRINKS_MAX = 6;

/** The capture as a PNG data URL, no wider than `widthMax` and within the byte bound: a busy element is halved until it fits. */
export function snapshotPNG(image: ScreenshotImage, widthMax: number): { readonly url: string; readonly width: number; readonly height: number } {
  assert(widthMax >= 1, 'A snapshot is at least a pixel wide');
  let current = image.getSize().width > widthMax ? atWidth(image, widthMax) : image;
  for (let shrink = 0; shrink < SNAPSHOT_SHRINKS_MAX; shrink += 1) {
    const png = current.toPNG();
    if (png.length <= SNAPSHOT_BYTES_MAX) {
      const size = current.getSize();
      return { url: `data:image/png;base64,${png.toString('base64')}`, width: size.width, height: size.height };
    }
    const width = Math.floor(current.getSize().width / 2);
    if (width < SNAPSHOT_WIDTH_MIN) {
      break;
    }
    current = atWidth(current, width);
  }
  throw new Error(`The element’s snapshot is larger than ${SNAPSHOT_BYTES_MAX / 1024} KiB at any width`);
}

/** The image `width` pixels wide, its proportions kept. */
function atWidth(image: ScreenshotImage, width: number): ScreenshotImage {
  const size = image.getSize();
  return image.resize({ width, height: Math.max(1, Math.round((size.height * width) / size.width)), quality: 'good' });
}
