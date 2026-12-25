// Letting a canvas frame's page go while nobody uses the editor, and bringing it back (openspec resource-budget 4.6).
// Only where the engine gives the memory back (src/lib/engineMemory.ts).
//
// A page in the canvas is a whole document of the person's site, with its scripts, styles, pictures and layers: on a
// long page, hundreds of megabytes the editor holds only so that the page can be pointed at. When the page rests
// (src/lib/pageIdle.ts) the frame is asked whether its page can come back exactly; if it can, it draws a picture of
// itself, the picture takes its place and the frame is unloaded. When a person comes back the page loads behind the
// picture, scrolls to where it was, and is shown once it is ready: the dev server never stopped, so this is the
// reload a person gets from the reload button, without the blank moment.
//
//   live       the page is in its frame;
//   asking     the editor rests: the frame is being asked, and then draws its picture;
//   released   the frame is unloaded and the picture stands for it;
//   returning  the editor is awake again: the page loads behind the picture.
//
// Nothing a person has is lost: the selection, the breakpoint and the zoom are the editor's own and stay; the scroll
// is kept by the frame for its next document (electron/preload/frameScrollMemory.ts); and a frame whose page holds
// what a reload would not bring back says no and stays loaded (electron/preload/frameRelease.ts).
//
// The state is a union and `nextCanvasRelease` is a pure function, so every step is tested without a browser; the
// asking and the waiting are in PreviewFrame.tsx.
import { CANVAS_RELEASE_MESSAGE, parseCanvasReleaseAnswer } from '../../../shared/properties/canvasRelease';
import { askFrameForPicture } from '../../../shared/drawing/framePicture';
import { assert } from '../../../shared/core/assert';

export const CANVAS_RELEASE_LIMITS = {
  /** How long a frame has to answer the ask. One with no frame script (Electron's own preload is older) never does. */
  answerMs: 1_500,
  /**
   * The most pixels a still picture has. A picture is a bitmap the frame draws and the editor shows: this is its
   * resolution, never a bound on the page. A page larger than this at the zoom on screen is drawn at fewer pixels per
   * CSS pixel and looks softer until the page is back. 16 megapixels is 64 MB while it is drawn, inside what every
   * engine's canvas takes (WebKit and Chromium both stop at 16,384 pixels a side).
   */
  stillPixelsMax: 16_777_216,
  /** The most picture pixels per CSS pixel the frame is asked for (shared/drawing/framePicture.ts takes up to 8). */
  stillScaleMax: 4,
  /**
   * How long a page that is ready may stay behind its picture for its scroll to be put back. The frame says when it
   * is in place (CANVAS_RELEASE_MESSAGE.restored); one that kept no scroll, or lost it, says nothing.
   */
  scrollSettleMs: 600,
} as const satisfies Record<string, number>;

/** The picture standing for an unloaded page. */
export interface CanvasStill {
  /** A PNG as a `data:` address. */
  readonly picture: string;
  /** The frame source the picture is of (PreviewFrame's key). */
  readonly key: string;
}

export type CanvasRelease =
  | { readonly kind: 'live' }
  | { readonly kind: 'asking'; readonly ask: number }
  | { readonly kind: 'released'; readonly still: CanvasStill }
  | { readonly kind: 'returning'; readonly still: CanvasStill };

export type CanvasReleaseEvent =
  /** The editor rests and the frame shows its page: ask number `ask` goes out. */
  | { readonly kind: 'rest'; readonly ask: number }
  /** A person is back, or something has to be shown. */
  | { readonly kind: 'wake' }
  /** Ask `ask` ended: with the picture, or with none (the frame said no, did not answer, or could not draw). */
  | { readonly kind: 'pictured'; readonly ask: number; readonly still: CanvasStill | undefined }
  /** The page loaded behind the picture is ready and in place. */
  | { readonly kind: 'shown' }
  /** The canvas was pointed at another page, or told to load its page again. */
  | { readonly kind: 'retarget' };

export const CANVAS_LIVE: CanvasRelease = { kind: 'live' };

export function nextCanvasRelease(state: CanvasRelease, event: CanvasReleaseEvent): CanvasRelease {
  switch (state.kind) {
    case 'live': {
      return event.kind === 'rest' ? { kind: 'asking', ask: event.ask } : state;
    }
    case 'asking': {
      switch (event.kind) {
        case 'pictured': {
          if (event.ask !== state.ask) {
            return state; // An answer to an ask that was given up.
          }
          return event.still === undefined ? CANVAS_LIVE : { kind: 'released', still: event.still };
        }
        // The page is wanted, or is no longer the one that was asked: it stays loaded and the ask is forgotten.
        case 'wake':
        case 'retarget': {
          return CANVAS_LIVE;
        }
        case 'rest':
        case 'shown': {
          return state;
        }
        default: {
          const unreachable: never = event;
          return unreachable;
        }
      }
    }
    case 'released': {
      // Another page to show is loaded behind the picture of the one before, as a person's own change of page is.
      return event.kind === 'wake' || event.kind === 'retarget' ? { kind: 'returning', still: state.still } : state;
    }
    case 'returning': {
      switch (event.kind) {
        case 'shown': {
          return CANVAS_LIVE;
        }
        // A page asked for is loaded to the end, even if the editor rests again first: something is waiting for it.
        case 'rest':
        case 'wake':
        case 'retarget':
        case 'pictured': {
          return state;
        }
        default: {
          const unreachable: never = event;
          return unreachable;
        }
      }
    }
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

/** The picture standing for the page, in the states that have one. */
export function stillOf(state: CanvasRelease): CanvasStill | undefined {
  return state.kind === 'released' || state.kind === 'returning' ? state.still : undefined;
}

/** How many picture pixels per CSS pixel to ask for: what the screen shows, within the picture's own bounds. */
export function stillScale(frame: {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly shownScale: number;
  readonly devicePixelRatio: number;
}): number {
  assert(frame.widthPx > 0, 'stillScale: a frame has a width');
  assert(frame.heightPx > 0, 'stillScale: a frame has a height');
  const onScreen = Math.max(frame.shownScale, 0.01) * Math.max(frame.devicePixelRatio, 1);
  const withinPixels = Math.sqrt(CANVAS_RELEASE_LIMITS.stillPixelsMax / (frame.widthPx * frame.heightPx));
  return Math.min(onScreen, withinPixels, CANVAS_RELEASE_LIMITS.stillScaleMax);
}

let asked = 0;

/** A number no other ask has, for telling answers apart. */
export function nextReleaseAsk(): number {
  asked += 1;
  return asked;
}

/**
 * Asks the frame element's page whether it can be let go, and if so for its picture. Undefined when it says no, does
 * not answer in time, or cannot draw: the page then stays loaded. Every wait ends (answerMs, and the drawing's own).
 */
export async function askForStill(frame: HTMLIFrameElement, ask: number, key: string): Promise<CanvasStill | undefined> {
  const target = frame.contentWindow;
  const widthPx = frame.clientWidth;
  const heightPx = frame.clientHeight;
  if (target === null || widthPx < 1 || heightPx < 1) {
    return undefined;
  }
  if (!(await mayRelease(target, ask))) {
    return undefined;
  }
  const shown = frame.getBoundingClientRect();
  const scale = stillScale({ widthPx, heightPx, shownScale: shown.width / Math.max(frame.offsetWidth, 1), devicePixelRatio: window.devicePixelRatio });
  const picture = await askFrameForPicture(target, { region: { x: 0, y: 0, width: widthPx, height: heightPx }, scale });
  return picture === undefined ? undefined : { picture, key };
}

function mayRelease(target: Window, ask: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (answer: 'allowed' | 'refused'): void => {
      window.removeEventListener('message', receive);
      window.clearTimeout(timer);
      resolve(answer === 'allowed');
    };
    const receive = (event: MessageEvent<unknown>): void => {
      if (event.source !== target) {
        return;
      }
      const answer = parseCanvasReleaseAnswer(event.data, ask);
      if (answer !== undefined) {
        finish(answer.held === undefined ? 'allowed' : 'refused');
      }
    };
    window.addEventListener('message', receive);
    const timer = window.setTimeout(() => finish('refused'), CANVAS_RELEASE_LIMITS.answerMs);
    // The ask holds nothing but a number, so it needs no target origin of its own.
    target.postMessage({ type: CANVAS_RELEASE_MESSAGE.ask, id: ask }, '*');
  });
}
