// Tells the page that holds this frame that a person is using it (shared/properties/pageActivity.ts): the page lets
// go of its canvas when nobody has touched it for a while, and a pointer moving over the canvas is a touch the page
// itself never sees.
//
// One report per PAGE_ACTIVITY_REPORT_MS at most, from listeners that take nothing from the page: passive, in capture,
// and they read only whether the browser made the event.
import { PAGE_ACTIVITY_MESSAGE, PAGE_ACTIVITY_REPORT_MS } from '../../shared/properties/pageActivity';

// A person's input, and only the browser's word for it (`isTrusted`): the document here is the site's own, and a
// carousel that clicks itself on a timer must not keep the editor awake. No focus event either: a script's `focus()`
// raises a trusted one, and a person's focus comes with a press or a key.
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
  'wheel',
  'touchstart',
  'dragover',
  'drop',
] as const;

export function reportPageActivity(): void {
  let reportedAtMs = Number.NEGATIVE_INFINITY;
  const report = (event: Event): void => {
    if (!event.isTrusted) {
      return;
    }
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
