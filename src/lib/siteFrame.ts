// What a frame that shows the person's site may do to the page around it. In Electron main keeps the window on the
// editor whatever a framed site asks for (electron/app/windowSecurity.ts). A browser has no such guard: a link with
// `target="_top"`, or a script that breaks out of frames, would take the whole tab, and the editor with it. So there
// the frame gives the site everything but the page around it. It keeps its own origin, storage and scripts, and
// what it opens in a new tab is an ordinary tab.
import { clientKind } from './clientPlatform';

const EVERYTHING_BUT_THE_TOP =
  'allow-same-origin allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation allow-orientation-lock';

/** The `sandbox` of a site's frame; none in Electron's window. */
export function siteFrameSandbox(): string | undefined {
  return clientKind() === 'electron' ? undefined : EVERYTHING_BUT_THE_TOP;
}
