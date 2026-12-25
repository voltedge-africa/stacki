// The small preview kept beside a sent image's name in its chat, so the transcript can show the picture
// without reading the full copy (chatImageStore.ts), and still can once that copy is gone. Why here: the main
// process has the image's bytes at the moment the message is recorded, so capture and the composer stay
// untouched. A JPEG 320 px wide is a few KB; one that would not fit the bound, or an image the platform cannot
// decode, gives no thumbnail, and the transcript falls back to the plain label. The decoder is the platform's
// (PlatformCapture.shrinkImage): a platform without one keeps the plain label for every image.
//
// Decoding is asynchronous on plain Node and a message is recorded in one step, so the previews of a message are made
// before it is handed to the agent host (`prepare`) and only looked up while it is recorded (`of`).
import { assert } from '../../../shared/core/assert';
import { AI_LIMITS } from '../../../shared/properties/ai/aiLimits';
import { THUMBNAIL_PREFIX } from '../../../shared/properties/ai/chatModel';
import type { PromptAttachment } from '../../../shared/ipc/aiChat';
import type { PlatformHost } from '../../host/platformHost';

const JPEG_QUALITIES = [70, 50, 30] as const;

type ImageAttachment = Extract<PromptAttachment, { readonly kind: 'image' }>;
type ShrinkImage = NonNullable<PlatformHost['capture']['shrinkImage']>;

export interface AttachmentThumbnails {
  /** Makes the previews of a message's images. Never rejects: an image without a preview keeps its label. */
  readonly prepare: (attachments: readonly PromptAttachment[]) => Promise<void>;
  /** The preview made for `attachment`, when one was. */
  readonly of: (attachment: ImageAttachment) => string | undefined;
}

export function createAttachmentThumbnails(shrink: ShrinkImage): AttachmentThumbnails {
  // Held as long as the message's own object is: nothing to clear.
  const made = new WeakMap<ImageAttachment, string>();
  return {
    prepare: async (attachments) => {
      for (const attachment of attachments) {
        if (attachment.kind === 'image' && !made.has(attachment)) {
          const url = await attachmentThumbnail(attachment, shrink).catch(() => undefined);
          if (url !== undefined) {
            made.set(attachment, url);
          }
        }
      }
    },
    of: (attachment) => made.get(attachment),
  };
}

/** A JPEG data URL of `attachment`, at most `AI_LIMITS.thumbnailEdgePx` wide, or undefined when it cannot be made within the bound. */
async function attachmentThumbnail(attachment: ImageAttachment, shrink: ShrinkImage): Promise<string | undefined> {
  const bytes = Buffer.from(attachment.data, 'base64');
  for (const quality of JPEG_QUALITIES) {
    const jpeg = await shrink(bytes, { width: AI_LIMITS.thumbnailEdgePx, quality });
    if (jpeg === undefined) {
      return undefined;
    }
    const url = `${THUMBNAIL_PREFIX}${jpeg.toString('base64')}`;
    if (url.length <= AI_LIMITS.thumbnailCharsMax) {
      assert(url.startsWith(THUMBNAIL_PREFIX), 'attachmentThumbnail: a JPEG data URL');
      return url;
    }
  }
  return undefined;
}
