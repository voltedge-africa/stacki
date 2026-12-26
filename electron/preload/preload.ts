// The preload, in two halves on one flag. In the app's own window it exposes
// window.avb, the API the renderer calls main through (preloadBridge.ts). In
// preview iframes — nodeIntegrationInSubFrames runs it there too — it runs the
// frame half (frameHalf.ts), which exposes nothing to the previewed site.
//
// The sandbox's require reaches only electron, so these modules ship as one
// bundle (scripts/build/bundleClients.ts). Their top levels only declare:
// everything a frame does starts from the calls below, so the app's window
// runs none of the frame half and a preview frame none of the bridge.
import { installFrameHalf } from './frameHalf';
import { exposeBridge } from './preloadBridge';
import { isDesignFrameDocument } from './designMode/designSnapshotFrame'; // Design mode (experimental)

// A Webstudio app's frame (webstudio-app:) is the app's own sandboxed document: it
// gets neither half. It talks to Webstudio only through postMessage and the RPC.
if (location.protocol === 'webstudio-app:') {
  // Nothing to install.
} else if (!process.isMainFrame && isDesignFrameDocument()) {
  // Design mode (experimental): a frame on its canvas is a still copy of a page, so it gets neither half.
} else if (!process.isMainFrame) {
  installFrameHalf();
} else {
  exposeBridge();
}
