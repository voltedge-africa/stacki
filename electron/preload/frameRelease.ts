// The frame's side of letting its page go while nobody uses the editor, and of coming back
// (shared/properties/canvasRelease.ts; the editor's side is src/features/preview/canvasRelease.ts).
//
// The editor asks before it unloads the frame. The frame says no when its page holds something that loading the page
// again would not bring back exactly: the person is using the site as a site, words are being edited, an edit is shown
// ahead of its rendering. Otherwise it keeps its scroll for the page's next document (frameScrollMemory.ts) and says
// yes. Only the frame can know these things: the editor cannot read another origin's document.
//
// A click a person made while the page was not on show yet (the editor shows a still picture, or the page before,
// until the new one is ready) is handed over as a point, and made here as a click at that point: it then goes the way
// of every click on the canvas (frameTargets.ts), held until the markers are read if it comes before them.
import { CANVAS_RELEASE_MESSAGE, parseCanvasReleaseAsk, parseHeldPress, type CanvasReleaseHold } from '../../shared/properties/canvasRelease';
import { canvasInert, canvasSelects } from './frameInteraction';
import { canvasEditsPending } from './framePendingEdit';
import { canvasInsertsPending } from './framePendingInsert';
import { pendingDeletesCount } from './framePendingDelete';
import { keepScrollForReturn } from './frameScrollMemory';

/** Elements a person types into: one of them with the caret means words in progress. */
const TYPED_INTO = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export function answerCanvasRelease(): void {
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent) {
      return;
    }
    const ask = parseCanvasReleaseAsk(event.data);
    if (ask !== undefined) {
      const held = releaseHeldBy();
      if (held === undefined) {
        keepScrollForReturn();
      }
      window.parent.postMessage({ type: CANVAS_RELEASE_MESSAGE.answer, id: ask, ...(held === undefined ? {} : { held }) }, '*');
      return;
    }
    const press = parseHeldPress(event.data);
    if (press !== undefined) {
      clickAt(press.x, press.y);
    }
  });
}

/** Why this page must stay loaded, or undefined when it can come back exactly. */
function releaseHeldBy(): CanvasReleaseHold | undefined {
  // Interact mode: the page acts on what the person does, and what it has become is theirs.
  if (canvasSelects() && !canvasInert()) {
    return 'interact';
  }
  const focused = document.activeElement;
  if (focused !== null && focused !== document.body && focused.matches(TYPED_INTO)) {
    return 'editing';
  }
  if (canvasEditsPending() || canvasInsertsPending() || pendingDeletesCount() > 0) {
    return 'pending';
  }
  return undefined;
}

// A click at a point of the viewport, on whatever is there now. It carries the point as a person's click does, which
// is what the canvas reads; the page itself gets it only in interact mode, exactly as it gets a person's.
function clickAt(x: number, y: number): void {
  const target = document.elementFromPoint(x, y) ?? document.documentElement;
  target.dispatchEvent(
    new MouseEvent('click', { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true, cancelable: true, composed: true, view: window }),
  );
}
