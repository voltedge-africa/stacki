// The words between the editor and a canvas frame about letting the frame's page go while nobody uses it, and
// bringing it back (src/features/preview/canvasRelease.ts, electron/preload/frameRelease.ts).
//
//   ask        editor to frame: may your page be unloaded now? It carries a number, so answers never mix.
//   answer     frame to editor: yes, and my scroll is kept for the page's next document; or no, and why not.
//   restored   frame to editor, from the next document: the page is back where it was scrolled.
//   heldPress  editor to frame: a person clicked here while your page was not on show yet; it is yours now.
//
// A frame answers for itself only. What it says is untrusted (a site's own script could say it): a false "yes" costs
// that site its own page state, a false "no" keeps its own page loaded.

export const CANVAS_RELEASE_MESSAGE = {
  ask: 'avb:release-ask',
  answer: 'avb:release-answer',
  restored: 'avb:scroll-restored',
  heldPress: 'avb:held-press',
} as const;

/**
 * Why a frame keeps its page: what it holds could not be brought back exactly by loading the page again.
 *   interact  the person is using the site as a site (a menu left open, a form half filled);
 *   editing   words are being edited on the canvas, or a field of the page has the caret;
 *   pending   an edit is shown ahead of the dev server's own rendering of it.
 */
export const CANVAS_RELEASE_HOLDS = ['interact', 'editing', 'pending'] as const;
export type CanvasReleaseHold = (typeof CANVAS_RELEASE_HOLDS)[number];

export interface CanvasReleaseAnswer {
  readonly id: number;
  readonly held: CanvasReleaseHold | undefined;
}

/** A point in the frame's own viewport, in CSS pixels. */
export interface HeldPress {
  readonly x: number;
  readonly y: number;
}

function typeOf(input: unknown): unknown {
  return typeof input === 'object' && input !== null && 'type' in input ? input.type : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The number of an ask, or undefined for anything else. */
export function parseCanvasReleaseAsk(input: unknown): number | undefined {
  if (typeOf(input) !== CANVAS_RELEASE_MESSAGE.ask || typeof input !== 'object' || input === null || !('id' in input)) {
    return undefined;
  }
  return finite(input.id) ? input.id : undefined;
}

/** The answer to ask `id`, or undefined for anything else, another ask's answer included. */
export function parseCanvasReleaseAnswer(input: unknown, id: number): CanvasReleaseAnswer | undefined {
  if (typeOf(input) !== CANVAS_RELEASE_MESSAGE.answer || typeof input !== 'object' || input === null || !('id' in input) || input.id !== id) {
    return undefined;
  }
  const held: unknown = 'held' in input ? input.held : undefined;
  if (held === undefined) {
    return { id, held: undefined };
  }
  const hold = CANVAS_RELEASE_HOLDS.find((name) => name === held);
  // A reason this editor does not know is still a no: an older editor must not unload what a newer frame keeps.
  return { id, held: hold ?? 'pending' };
}

export function isScrollRestored(input: unknown): boolean {
  return typeOf(input) === CANVAS_RELEASE_MESSAGE.restored;
}

export function parseHeldPress(input: unknown): HeldPress | undefined {
  if (typeOf(input) !== CANVAS_RELEASE_MESSAGE.heldPress || typeof input !== 'object' || input === null || !('x' in input) || !('y' in input)) {
    return undefined;
  }
  const { x, y } = input;
  return finite(x) && finite(y) && x >= 0 && y >= 0 ? { x, y } : undefined;
}
