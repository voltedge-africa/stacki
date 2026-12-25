// A trackpad pinch in Safari and in the webview of the desktop shell on a Mac. Chromium and Firefox tell a page of a
// pinch as a wheel with Ctrl held, which is what the canvases zoom by; WebKit has events of its own (`gesturechange`,
// with the scale since the pinch began) and would zoom the whole page. So a pinch becomes the wheel the others send,
// at the point under the pointer.

/** Chromium's wheel delta for a pinch: what one natural-log unit of scale is worth. */
const DELTA_PER_LOG_SCALE = 100;

interface Pinch {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** The numbers of a WebKit gesture event, which the DOM's types do not know. */
function pinchOf(event: Event): Pinch | undefined {
  const [scale, clientX, clientY] = ['scale', 'clientX', 'clientY'].map((name): unknown => Reflect.get(event, name));
  return typeof scale === 'number' && scale > 0 && typeof clientX === 'number' && typeof clientY === 'number' ? { scale, clientX, clientY } : undefined;
}

/** Sends each pinch on `page` as wheels, until the returned function is called. Does nothing where pinches are wheels. */
export function sendPinchAsWheel(page: Window): () => void {
  let scale = 1;
  const start = (event: Event): void => {
    scale = 1;
    event.preventDefault();
  };
  const change = (event: Event): void => {
    event.preventDefault();
    const pinch = pinchOf(event);
    if (pinch === undefined) {
      return;
    }
    const deltaY = -Math.log(pinch.scale / scale) * DELTA_PER_LOG_SCALE;
    scale = pinch.scale;
    const target = event.target ?? page.document.documentElement;
    target.dispatchEvent(
      new WheelEvent('wheel', { deltaY, ctrlKey: true, clientX: pinch.clientX, clientY: pinch.clientY, bubbles: true, cancelable: true, composed: true }),
    );
  };
  page.addEventListener('gesturestart', start);
  page.addEventListener('gesturechange', change);
  return () => {
    page.removeEventListener('gesturestart', start);
    page.removeEventListener('gesturechange', change);
  };
}
