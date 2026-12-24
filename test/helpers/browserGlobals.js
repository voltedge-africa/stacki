// Goal: give a jsdom suite the browser globals Base UI (under the shared controls) reads, as every browser has them: the animation
// frame functions and the DOM's own classes. Methodology: a suite copies the few globals React needs onto Node's and rarely all of
// these, so each is answered by whichever window the suite has installed at the moment it is read, and a frame by a timer when there
// is none. A suite that sets its own keeps it. With no window installed they read as undefined, as in Node. Loaded by vitestSetup.mts
// for every Vitest suite, and by popupDom.js for a suite that is a program of its own.
const FRAME_MS = 16;
const suiteWindow = () => (typeof globalThis.window === 'object' ? (globalThis.window ?? undefined) : undefined);

const frames = {
  requestAnimationFrame: (callback) => suiteWindow()?.requestAnimationFrame?.(callback) ?? Number(setTimeout(() => callback(performance.now()), FRAME_MS)),
  cancelAnimationFrame: (handle) => {
    const own = suiteWindow()?.cancelAnimationFrame;
    if (own === undefined) {
      clearTimeout(handle);
    } else {
      own(handle);
    }
  },
};
const DOM_NAMES = ['DOMRect', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'ShadowRoot', 'getComputedStyle'];

function answer(name, read) {
  if (name in globalThis) {
    return;
  }
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get: read,
    set(value) {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: true });
    },
  });
}
for (const [name, value] of Object.entries(frames)) {
  answer(name, () => value);
}
for (const name of DOM_NAMES) {
  answer(name, () => suiteWindow()?.[name]);
}
