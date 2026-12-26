// Imported for its effect, first of all by src/main.tsx: modules of the page read `window.avb` as they load, so the
// bridge of a page served to a browser has to exist before any of them runs (./browserBridge.ts).
import { browserBridge } from './browserBridge';

const bridge = browserBridge(window);
if (bridge !== undefined) {
  window.avb = bridge.avb;
  window.webstudioBoot = bridge.webstudioBoot;
}
