// Tells the page that holds this frame that a person is using it (shared/properties/pageActivity.ts): the page lets
// go of its canvas when nobody has touched it for a while, and a pointer moving over the canvas is a touch the page
// itself never sees.
//
// One report per PAGE_ACTIVITY_REPORT_MS at most, from listeners that take nothing from the page: passive, in capture,
// and they read nothing of the event.
import { PAGE_ACTIVITY_MESSAGE, PAGE_ACTIVITY_REPORT_MS } from '../../shared/properties/pageActivity';

// The same signs of use as the page's own (src/lib/pageIdle.ts). `focus` in capture covers a field taking the caret.
const INPUT_EVENTS = [
  'pointermove',
  'pointerdown',
  'pointerup',
  'mousemove',
  'click',
  'contextmenu',
  'keydown',
  'keyup',
  'input',
  'focus',
  'wheel',
  'touchstart',
  'dragover',
  'drop',
] as const;

export function reportPageActivity(): void {
  let reportedAtMs = Number.NEGATIVE_INFINITY;
  const report = (): void => {
    const nowMs = performance.now();
    if (nowMs - reportedAtMs < PAGE_ACTIVITY_REPORT_MS) {
      return;
    }
    reportedAtMs = nowMs;
    try {
      window.parent.postMessage({ type: PAGE_ACTIVITY_MESSAGE }, '*');
    } catch {
      // No parent to tell: the frame was taken out of its page.
    }
  };
  for (const name of INPUT_EVENTS) {
    window.addEventListener(name, report, { capture: true, passive: true });
  }
}
