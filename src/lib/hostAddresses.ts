// Where the page loads what the services serve it: a file of the project, an app's document, a speech model's file.
//
// Electron's window reads them from three schemes of its own (`webstudio-asset:`, `webstudio-app:`, `webstudio-model:`,
// registered in electron/main.ts). A browser has no such schemes, so the server answers the same three under
// routes of its own origin (electron/http/editorServer.ts), and the tab's transport says so here before the first
// render (src/ipc/transport/browserBridge.ts). Every address the page builds goes through this file, so the two
// forms never meet.

let serverOrigin: string | undefined;

/** Says the page was served over HTTP from `origin`, which answers the three routes. */
export function serveAddressesFrom(origin: string): void {
  serverOrigin = origin;
}

/**
 * A file of the open project, by its absolute path already encoded segment by segment with no leading slash
 * (`home/me/site/a%20b.png`, `C:/site/a.png`).
 */
export function assetAddress(encodedPath: string): string {
  return serverOrigin === undefined ? `webstudio-asset://local/${encodedPath}` : `${serverOrigin}/asset/${encodedPath}`;
}

/**
 * A file of an installed app, by its encoded path inside the app. In Electron each app is an origin of its own;
 * over HTTP the server sends the request on to an address signed for that app (an app's sandboxed frame carries no
 * cookie), and the frame's sandbox gives it an origin of its own.
 */
export function appAddress(appId: string, encodedPath: string): string {
  return serverOrigin === undefined ? `webstudio-app://${appId}/${encodedPath}` : `${serverOrigin}/app/${appId}/${encodedPath}`;
}

/** A downloaded speech model's folder or file: `rest` is `<model>/<revision>/…`. */
export function modelAddress(rest: string): string {
  return serverOrigin === undefined ? `webstudio-model://whisper/${rest}` : `${serverOrigin}/model/whisper/${rest}`;
}
