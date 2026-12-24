// Goal: give a jsdom suite the browser globals Base UI (under the shared controls) reads, as every browser has them: the animation
// frame functions and the DOM's own classes. Methodology: a suite copies the few globals React needs onto Node's and rarely all of
// these, so each is answered by whichever window the suite has installed at the moment it is read, and a frame by a timer when there
// is none. A suite that sets its own keeps it. With no window installed they read as undefined, as in Node. Loaded by vitestSetup.mts
// for every Vitest suite.
const FRAME_MS = 16;

// The window a suite has installed at this moment, read through `unknown`: in Node it is absent, whatever the DOM types say.
function suiteWindow(): object | undefined {
  const installed: unknown = Reflect.get(globalThis, 'window');
  return typeof installed === 'object' && installed !== null ? installed : undefined;
}

// What calling a window function gave, or that the window has no such function.
type WindowCall = { readonly kind: 'called'; readonly value: unknown } | { readonly kind: 'absent' };

// Calls the installed window's own function of that name, when it has one.
function callWindow(installed: object | undefined, name: string, thisArgument: unknown, argumentsList: readonly unknown[]): WindowCall {
  const own: unknown = installed === undefined ? undefined : Reflect.get(installed, name);
  if (typeof own !== 'function') {
    return { kind: 'absent' };
  }
  return { kind: 'called', value: Reflect.apply(own, thisArgument, argumentsList) };
}

const frames = {
  requestAnimationFrame: (callback: FrameRequestCallback): unknown => {
    const installed = suiteWindow();
    const call = callWindow(installed, 'requestAnimationFrame', installed, [callback]);
    const handle = call.kind === 'called' ? call.value : undefined;
    return handle ?? Number(setTimeout(() => callback(performance.now()), FRAME_MS));
  },
  cancelAnimationFrame: (handle: number): void => {
    if (callWindow(suiteWindow(), 'cancelAnimationFrame', undefined, [handle]).kind === 'absent') {
      clearTimeout(handle);
    }
  },
};
const DOM_NAMES = ['DOMRect', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'ShadowRoot', 'getComputedStyle'] as const;

function answer(name: string, read: () => unknown): void {
  if (name in globalThis) {
    return;
  }
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get: read,
    set(value: unknown) {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: true });
    },
  });
}
for (const [name, value] of Object.entries(frames)) {
  answer(name, () => value);
}
for (const name of DOM_NAMES) {
  answer(name, () => {
    const installed = suiteWindow();
    return installed === undefined ? undefined : Reflect.get(installed, name);
  });
}

// A module, not a script: its names stay its own instead of joining the global scope every suite type-checks against.
export {};
