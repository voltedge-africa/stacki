// First, for its effect: in a browser tab it makes `window.avb`, which the modules below read as they load.
import { takeRestReturn } from './features/pageRest/restReturn';
import { restReturn } from './lib/restState';
import './ipc/transport/installBridge';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { assert } from '../shared/core/assert';
import App from './app/App';
import { AppBoundary } from './app/recovery/AppBoundary';
import { mirrorLocalePreference } from './ipc/localeBridge';
import { DESKTOP_CATALOGS } from './lib/i18n/desktopCatalogs';
import { LocaleProvider } from './lib/i18n/LocaleProvider';
import { runAfterFirstPaint } from './app/startupMarks';
import { bootSeed } from './lib/bootSeed';
import { clientKind, windowButtonsPlatform } from './lib/clientPlatform';
import { ServedPage } from './app/shell/ServedPage';
import { loadShell, startProject } from './app/shell/lazyShell';
import GlobalTooltip from './ui/GlobalTooltip';
import { watchStrayErrors } from './ui/strayErrors';
import './app/styles.css';
// The design tokens are app-wide (:root): shared controls drawn outside the Style panel read them too.
import './features/style/tokens.css';

const rootElement = document.getElementById('root');
assert(rootElement !== null, 'Renderer root element exists.');
document.documentElement.dataset['platform'] = windowButtonsPlatform();
trackWindowZoom();
// The window's own lifetime: an error nothing caught is said once, whatever is on screen.
watchStrayErrors(window);

// A window that opens a project renders the project's real shell in its first frame, so its chunk is awaited
// first (nothing is drawn meanwhile: the window is still hidden, main shows it on the first real frame). A start
// screen needs nothing awaited. A chunk that fails to load must not leave a blank window: render anyway, and the
// app's own lazy boundary reports the failure.
// A page that replaced a resting one takes its record first: the project's first frame is drawn from it.
const shellReady = takeRestReturn().then(() => {
  const owed = restReturn()?.projectPath ?? bootSeed().project?.path;
  return owed === undefined
    ? undefined
    : Promise.all([loadShell(), startProject(owed)]).then(
        () => undefined,
        () => undefined,
      );
});
void shellReady.then(() => {
  createRoot(rootElement).render(
    <LocaleProvider catalogs={DESKTOP_CATALOGS} onPreference={mirrorLocalePreference}>
      <AppBoundary>
        <React.Suspense fallback={undefined}>
          <App />
        </React.Suspense>
        <GlobalTooltip />
        {clientKind() === 'electron' ? undefined : <ServedPage />}
      </AppBoundary>
    </LocaleProvider>,
  );
  runAfterFirstPaint();
});

// The page zoom (⌘+ / ⌘−), as `--window-zoom`. Electron's window has no frame, its own buttons are drawn by the system
// over the page and never zoom, so space kept clear for them is divided by it (styles.css .titlebar). There the
// window's outer width is in screen points and its inner width in CSS pixels, so their ratio is the zoom. In a browser's
// tab the outer width counts the browser's own panels, and neither there nor in the desktop shell is anything drawn
// over the page: the zoom is 1 and stays so.
function trackWindowZoom(): void {
  if (clientKind() !== 'electron') {
    return;
  }
  document.documentElement.dataset['window'] = 'frameless';
  const update = () => {
    const zoom = window.outerWidth / window.innerWidth;
    const bounded = Number.isFinite(zoom) && zoom > 0 ? Math.min(Math.max(zoom, 0.25), 5) : 1;
    assert(bounded >= 0.25, 'A window zoom stays within Electron’s range');
    document.documentElement.style.setProperty('--window-zoom', bounded.toFixed(3));
  };
  update();
  window.addEventListener('resize', update);
}
