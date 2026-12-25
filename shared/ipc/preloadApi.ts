// The bridge the renderer calls the server through, as a type: `window.avb`. Its members are the rows of the
// bridge table (shared/ipc/bridgeTable.ts), which is also what builds it at run time, in Electron's preload and
// in a page that reaches the server over a WebSocket; this file adds nothing of its own and has no runtime imports.
// Results remain unknown until a renderer boundary parses them.
import type { BridgeExtras, BridgeRows } from './bridgeTable';

export type PreloadBridge = BridgeRows & BridgeExtras;
