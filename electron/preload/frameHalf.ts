// The frame half of the preload: what runs in a preview frame, and nothing of the bridge. It exposes nothing to the
// previewed site: it reports the page's height, marks and measures what the editor tracks, and answers the canvas
// (the frame*.ts modules).
//
// Two programs start it. Under Electron the preload does, in every subframe (preload.ts). In a browser no preload
// exists, so the server's preview proxy puts frameScript.ts into each framed document, first, and that does
// (electron/http/previewProxy.ts). Everything here is the page's own DOM and `window.parent.postMessage`: nothing
// of Electron, which is what lets one half serve both.
import { occurrenceOf } from './frameReports';
import { renderToken } from './frameRegions';
import { answerAliveChecks } from './frameAlive';
import { answerCanvasContext } from './frameCanvasContext';
import { installCanvasText } from './frameText';
import { installCanvasImage } from './frameImage';
import { canvasSelects } from './frameInteraction';
import { listenForDesign, markFrameMode } from './frameDesign';
import { listenForQueries, startWhenReady } from './frameQueries';
import { installCanvasPointer } from './frameTargets';
import { listenForAppChannel } from './frameChannel';
import { rememberScrollAcrossRecovery } from './frameScrollMemory';
import { answerCanvasRelease } from './frameRelease';
import { reportPageActivity } from './frameActivity';
import { reportErrorOverlay } from './frameErrorOverlay';
import { reportSectionFailures } from './frameSectionFailures';
import { installPageScrollReport } from './frameScrollbar';
import { listenForDesignSnapshots } from './designMode/designSnapshotFrame'; // Design mode (experimental)

/** Installs everything a preview frame does. Called once, before any of the page's own scripts run. */
export function installFrameHalf(): void {
  const post = (message: unknown) => window.parent.postMessage(message, '*');
  // First, so a frame can say it is there whatever happens to the rest (frameAlive.ts).
  answerAliveChecks();
  // A person using the frame keeps the editor awake (frameActivity.ts); a frame nobody uses may be let go (frameRelease.ts).
  reportPageActivity();
  answerCanvasRelease();
  answerCanvasContext();
  // Registered first, so a double click on an image is heard before text editing (which takes the nearest words of a
  // stretched link) and before the one that opens a component.
  installCanvasImage(post, canvasSelects);
  // Opening text selects what holds it. Prop text is already selected by the
  // two clicks before the double click: its element lives in the component's
  // file, where a page path would name some other node on the page.
  installCanvasText(post, canvasSelects, (target, element) => {
    if (target.from === 'prop') {
      return;
    }
    post({
      type: 'avb:click-node',
      path: target.parent,
      outside: false,
      occurrence: occurrenceOf(target.parent, element),
      token: renderToken,
    });
  });
  markFrameMode();
  rememberScrollAcrossRecovery();
  reportErrorOverlay(post);
  if (location.hash.includes('avb-design')) {
    reportSectionFailures(post); // Only the canvas has a notice to show; a tile or a thumbnail has no one to tell.
  }
  listenForDesign();
  listenForDesignSnapshots(); // Design mode (experimental)
  listenForQueries();
  // Before any message can arrive on it: the app's shown-ahead edits come this way (frameChannel.ts).
  listenForAppChannel();
  // Before any page script can listen, so none can keep a click from the canvas (frameTargets.ts).
  installCanvasPointer();
  startWhenReady();
  // The canvas draws the page's scrollbar beside the frame from these reports (frameScrollbar.ts). Last, so the
  // canvas's own listeners are in place whatever happens here.
  installPageScrollReport(post);
}
