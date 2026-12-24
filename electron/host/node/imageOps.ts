// Reading, shrinking and encoding a picture: the parts of Electron's `nativeImage` the app uses, on `sharp`.
//
// `sharp` is loaded by the first picture and not before. It maps some 20 MB of codecs into the process, and a server
// that is idle on the start screen has no picture to read. Its cache is switched off for the same reason: each
// picture here is read once.
//
// Two things are better than `nativeImage`, on purpose. A photo is turned the way its camera says, and a see-through
// picture is laid on white where it becomes a JPEG, which has no transparency (Electron made it black).
import type sharp from 'sharp';
import type { Sharp } from 'sharp';
import { assert } from '../../../shared/core/assert';
import { err, ok, type Result } from '../../../shared/core/result';

interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** A picture that was read. Resizing and encoding never change it; each gives something new. */
export interface HostImage {
  readonly getSize: () => ImageSize;
  /** The picture at this width, its proportions kept. */
  readonly resize: (size: { readonly width: number }) => HostImage;
  readonly toPNG: () => Promise<Buffer>;
  /** `quality` from 1 to 100. */
  readonly toJPEG: (quality: number) => Promise<Buffer>;
}

/** `no-codec`: `sharp` is not installed for this computer, a fault of the build and not of the picture. */
export type ImageFailure = { readonly kind: 'not-an-image' } | { readonly kind: 'no-codec'; readonly detail: string };

let loading: Promise<typeof sharp> | undefined;

function loadSharp(): Promise<typeof sharp> {
  loading ??= import('sharp').then((module) => {
    module.default.cache(false);
    return module.default;
  });
  return loading;
}

/** Pixels, not drawings: an SVG is a program for a renderer, and `nativeImage` did not read one either. */
const PIXEL_FORMATS: ReadonlySet<string> = new Set(['avif', 'gif', 'heif', 'jpeg', 'png', 'tiff', 'webp']);

/** Reads a picture from its file's bytes. Only the first frame of an animation is used. */
export async function readImage(bytes: Uint8Array): Promise<Result<HostImage, ImageFailure>> {
  let decode: typeof sharp;
  try {
    decode = await loadSharp();
  } catch (error: unknown) {
    return err({ kind: 'no-codec', detail: error instanceof Error ? error.message : String(error) });
  }
  try {
    // No limit on its size (AGENTS.md rule 11). Read in rows from top to bottom, a huge picture is never whole in memory.
    const source = decode(bytes, { limitInputPixels: false, sequentialRead: true });
    const { format, autoOrient } = await source.metadata();
    if (!PIXEL_FORMATS.has(format)) {
      return err({ kind: 'not-an-image' });
    }
    return ok(new DecodedImage(source.autoOrient(), autoOrient));
  } catch {
    return err({ kind: 'not-an-image' });
  }
}

class DecodedImage implements HostImage {
  constructor(
    private readonly pipeline: Sharp,
    private readonly size: ImageSize,
  ) {}

  getSize(): ImageSize {
    return this.size;
  }

  /** Resizing twice shrinks the original once, to the last size asked for. */
  resize({ width }: { readonly width: number }): HostImage {
    assert(Number.isSafeInteger(width), 'imageOps: a width is a whole number of pixels');
    assert(width > 0, 'imageOps: a picture is at least one pixel wide');
    const height = Math.max(1, Math.round((this.size.height * width) / this.size.width));
    return new DecodedImage(this.pipeline.clone().resize(width, height, { fit: 'fill' }), { width, height });
  }

  toPNG(): Promise<Buffer> {
    return this.pipeline.clone().png().toBuffer();
  }

  toJPEG(quality: number): Promise<Buffer> {
    return this.pipeline.clone().flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
  }
}
