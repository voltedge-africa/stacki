// The canvas frame's picture of itself, for AI screenshots, recordings and an app's `canvas.snapshot` in a browser,
// where the page that holds the frame cannot read it (shared/drawing/framePicture.ts). Electron photographs its window
// instead, so only the browser's frame script installs this (frameScript.ts).
import { drawDocument } from '../../shared/drawing/documentPicture';
import { answerPictureRequests } from '../../shared/drawing/framePicture';
import { createPictureAssets, type PictureAssets } from '../../shared/drawing/pictureAssets';

/** The proxy's own path that reads a public picture or font for this page (electron/http/previewProxy.ts). */
const FILE_PATH = '/.stacki/file';

export function installFrameDrawing(): void {
  let assets: PictureAssets | undefined;
  answerPictureRequests(async ({ region, scale }) => {
    assets ??= createPictureAssets(async (address) => {
      const answer = await fetch(`${FILE_PATH}?address=${encodeURIComponent(address)}`);
      return answer.ok ? answer.blob() : undefined;
    });
    // A frame inside the site is another site's: its box stays empty.
    const canvas = await drawDocument(document, { region, scale, assets, frame: async () => undefined });
    return canvas.toDataURL('image/png');
  });
}
