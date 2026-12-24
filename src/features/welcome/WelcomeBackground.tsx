// The start screen's backdrop: a static gradient, and over it the moving one (WelcomeShaderCanvas.tsx) where that is
// free to give. The gradient approximates a still frame of it, so nothing is missing where it does not move.
//
// The moving one is a WebGL context and a frame loop, on a screen people leave open. Chromium gives both to its own
// graphics process and stops them when the window is hidden or loses focus (welcomeMotion.ts). In the system webview they
// are paid for inside the page's process, which has no room for decoration (docs/plans/thin-client.md), so there it is
// the gradient, as it is for whoever asked for less motion and on modest hardware.
import { useSyncExternalStore } from 'react';
import { lazyPanel } from '../../ui/lazyPanel';
import { isChromiumEngine, welcomeMotionAllowed } from './welcomeMotion';

const WelcomeShaderCanvas = lazyPanel(() => import('./WelcomeShaderCanvas'));

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeMotion(changed: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
}

function mayMove(): boolean {
  const memoryGB = 'deviceMemory' in navigator ? navigator.deviceMemory : undefined;
  return isChromiumEngine(navigator.userAgent) && !window.matchMedia(REDUCED_MOTION).matches && welcomeMotionAllowed(navigator.hardwareConcurrency, memoryGB);
}

export default function WelcomeBackground() {
  const moves = useSyncExternalStore(subscribeMotion, mayMove);
  return (
    <div className="welcome-bg" aria-hidden="true">
      {moves && <WelcomeShaderCanvas />}
    </div>
  );
}
