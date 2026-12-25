// The canvas's frame script for a browser: the frame half of the preload (frameHalf.ts) as a program of its own.
//
// Electron runs the preload in every subframe. A browser has no preload, so the server's preview proxy writes this
// program into each document a frame asks for, before anything of the site's (electron/http/previewProxy.ts), and
// scripts/build/bundleClients.ts builds it as one self-contained file for that.
//
// It runs in the page's own world, not in an isolated one as the preload does: the site's scripts can see what it
// adds to the page and could interfere with it. It is first in the document, so its listeners are in place before
// any of them runs, and it keeps nothing a site could misuse: all it does is report to and answer the frame's parent.
import { answerMarkKeys } from '../../shared/page/markKeys';
import { installFrameHalf } from './frameHalf';
import { installFrameDrawing, readThroughTheProxy } from './frameDrawing';
import { forwardMenuKeys } from './frameMenuKeys';
import { isDesignFrameDocument } from './designMode/designSnapshotFrame'; // Design mode (experimental)

// Only in a frame: the same document opened in a tab of its own is the person's site and nothing else. A frame on
// design mode's canvas is a still copy of a page and gets nothing, as under Electron.
if (window.parent !== window && !isDesignFrameDocument()) {
  // Before the editors' own listeners, which end a key's way.
  answerMarkKeys(window, { primary: /Mac|iPhone|iPad/.test(navigator.platform) ? 'meta' : 'control', editors: '[data-avb-text-blocks]' });
  installFrameHalf();
  forwardMenuKeys('before-the-page');
  installFrameDrawing(readThroughTheProxy);
}
