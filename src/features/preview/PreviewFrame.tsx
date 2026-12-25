import React, { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import { CANVAS_RELEASE_MESSAGE, isScrollRestored } from '../../../shared/properties/canvasRelease';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { releasedFramesGiveMemoryBack } from '../../lib/engineMemory';
import { markAway, usePageRest, wakePage } from '../../lib/pageIdle';
import { siteFrameSandbox } from '../../lib/siteFrame';
import { askForStill, CANVAS_LIVE, CANVAS_RELEASE_LIMITS, nextCanvasRelease, nextReleaseAsk, stillOf, type CanvasRelease } from './canvasRelease';
import { pageLoadEnd, pageLoadStart } from './pageLoadState';
import { registerPreviewFrame } from './previewFrames';
import { parsePreviewMessage } from './previewMessages';
import './canvasStill.css';

interface FrameSource {
  readonly key: string;
  readonly url: string;
}

interface PreviewFrameProps {
  readonly url: string;
  readonly refreshKey: string | number;
  readonly title: string;
  readonly frameRef?: React.ForwardedRef<HTMLIFrameElement>;
  readonly onLoad: (event: React.SyntheticEvent<HTMLIFrameElement>) => void;
}

/** How long a click made on a page that was not on show yet is still that page's to take: past it, it is forgotten. */
const HELD_PRESS_MS_MAX = 10_000;

/** Keep at most two documents: the last ready page and its replacement.
 * Distinct windows keep the old page's messages out of the new editor session.
 *
 * While nobody uses the editor the page is let go altogether and a still picture of it stands in its place
 * (canvasRelease.ts); it loads again behind the picture when a person comes back. */
export function PreviewFrame({ url, refreshKey, title, frameRef, onLoad }: PreviewFrameProps) {
  const translate = useTranslate();
  const target = useMemo(() => ({ key: JSON.stringify([url, refreshKey]), url }), [url, refreshKey]);
  const latest = useRef(target.key);
  latest.current = target.key;
  const [shown, setShown] = useState<FrameSource>();
  const { attach, element } = useFrameReady(target, frameRef, setShown);
  const loading = shown?.key !== target.key;
  const forget = useCallback(() => setShown(undefined), []);
  const release = useCanvasRelease(target.key, { ready: !loading, element, forget });
  const unloaded = release.kind === 'released';
  const still = stillOf(release);
  const retained = loading && !unloaded ? shown : undefined;
  // What a person sees while the page they asked for is not on show yet: the page before, or the still picture.
  const covered = still !== undefined || retained !== undefined;
  const press = useHeldPress({ covered, element });
  // The address bar draws the loading line from this; ending on unmount keeps it from sticking. Each page
  // switched to is a new report, so the line returns even after it gave up on one that never answered. An unloaded
  // page is not on its way: the line stays away until a person is back and it loads.
  const frameId = useId();
  useEffect(() => {
    if (!loading || unloaded) {
      return undefined;
    }
    pageLoadStart(frameId);
    return () => pageLoadEnd(frameId);
  }, [loading, unloaded, frameId, target.key]);
  // A frame with its page can be asked whether it is still there (previewSupervisor.ts).
  useEffect(() => (loading ? undefined : registerPreviewFrame(frameId, element)), [loading, frameId, element]);
  const frames = unloaded ? [] : retained ? [retained, target] : [target];
  return (
    <>
      {frames.map((source) => {
        const current = source.key === target.key;
        return (
          <iframe
            key={source.key}
            ref={current ? attach : undefined}
            // Before the address: a sandbox counts from the load that follows it.
            sandbox={siteFrameSandbox()}
            src={`${source.url}#avb-design`}
            title={current ? title : translate('preview.frame.previous', { title })}
            aria-hidden={!current}
            tabIndex={current ? undefined : -1}
            style={{
              visibility: current && covered ? 'hidden' : 'visible',
              pointerEvents: current ? undefined : 'none',
            }}
            onLoad={(event) => {
              if (!current || latest.current !== source.key) {
                return;
              }
              setShown(source);
              onLoad(event);
            }}
          />
        );
      })}
      {still !== undefined && <img className="canvas-still" src={still.picture} alt={title} draggable={false} data-canvas-still={release.kind} />}
      {/* Over the page before and the picture, neither of which can take a click: it is kept for the page on its way. */}
      {covered && <div className="canvas-press-catcher" onClick={press} />}
    </>
  );
}

function useFrameReady(
  target: FrameSource,
  forwardedRef: React.ForwardedRef<HTMLIFrameElement> | undefined,
  show: React.Dispatch<React.SetStateAction<FrameSource | undefined>>,
) {
  const frame = useRef<HTMLIFrameElement>();
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>): void => {
      if (!frame.current || event.source !== frame.current.contentWindow) {
        return;
      }
      if (parsePreviewMessage(event.data)?.kind === 'canvas-ready') {
        // The preload announces this after parsing and mapping the document.
        // Waiting for load instead also waits for images and embedded resources.
        show(target);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [target, show]);
  const attach = useCallback<React.RefCallback<HTMLIFrameElement>>(
    (element): void => {
      frame.current = element ?? undefined;
      if (typeof forwardedRef === 'function') {
        forwardedRef(element);
      } else if (forwardedRef) {
        forwardedRef.current = element;
      }
    },
    [forwardedRef],
  );
  const element = useCallback(() => frame.current, []);
  return { attach, element };
}

interface ReleasableFrame {
  /** Whether the frame shows the page it was pointed at. */
  readonly ready: boolean;
  readonly element: () => HTMLIFrameElement | undefined;
  /** Forgets which page was on show: the next one to load is new, with no page before it. */
  readonly forget: () => void;
}

/**
 * The release of this frame's page (canvasRelease.ts), driven by whether the editor rests (src/lib/pageIdle.ts). A
 * host that never starts the idle watch (Studio) is always awake, and its frames are always live; so are the frames
 * of an engine that would keep the memory anyway (src/lib/engineMemory.ts).
 */
function useCanvasRelease(key: string, frame: ReleasableFrame): CanvasRelease {
  const rest = usePageRest();
  const [state, dispatch] = useReducer(nextCanvasRelease, CANVAS_LIVE);
  const { ready, element, forget } = frame;
  // The page that was asked in this rest and stayed (it said no, or could not draw): not asked again until the editor
  // has been awake, or it would be asked for as long as the rest lasts.
  const kept = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (rest === 'awake') {
      kept.current = undefined;
      dispatch({ kind: 'wake' });
      return;
    }
    // A page on its way back is loaded to the end, then asked anew if the editor still rests.
    if (state.kind === 'returning') {
      kept.current = undefined;
      return;
    }
    const shownFrame = ready ? element() : undefined;
    if (state.kind !== 'live' || shownFrame === undefined || kept.current === key || !releasedFramesGiveMemoryBack(navigator.userAgent)) {
      return;
    }
    kept.current = key;
    const ask = nextReleaseAsk();
    dispatch({ kind: 'rest', ask });
    // Ends: askForStill bounds each of its waits. An answer that comes after the state moved on names an ask the
    // state no longer holds, and changes nothing.
    void askForStill(shownFrame, ask, key).then(
      (still) => dispatch({ kind: 'pictured', ask, still }),
      () => dispatch({ kind: 'pictured', ask, still: undefined }),
    );
  }, [rest, ready, key, state.kind, element]);
  // Pointed at another page, or told to load this one again: never on the first render.
  const pointedAt = useRef(key);
  useEffect(() => {
    if (pointedAt.current !== key) {
      pointedAt.current = key;
      // A new page to show is not rest, whoever asked for it.
      wakePage();
      dispatch({ kind: 'retarget' });
    }
  }, [key]);
  // Whoever needs the canvas (a capture, an app's call) waits until it is back (whenPageIsBack).
  const gone = state.kind === 'released' || state.kind === 'returning';
  useEffect(() => (gone ? markAway() : undefined), [gone]);
  useEffect(() => {
    if (state.kind === 'released') {
      forget();
    }
  }, [state.kind, forget]);
  useReturnedInPlace({ returning: state.kind === 'returning', ready, element, shown: () => dispatch({ kind: 'shown' }) });
  return state;
}

/**
 * Says when a page loading behind its picture can be shown: it is ready, and scrolled to where it was. The frame says
 * when its scroll is back (it may say so before it is ready); one that never says is shown after scrollSettleMs.
 */
function useReturnedInPlace(frame: {
  readonly returning: boolean;
  readonly ready: boolean;
  readonly element: () => HTMLIFrameElement | undefined;
  readonly shown: () => void;
}): void {
  const { returning, ready, element } = frame;
  const shown = useRef(frame.shown);
  shown.current = frame.shown;
  const [inPlace, setInPlace] = useState(false);
  useEffect(() => {
    if (!returning) {
      setInPlace(false);
      return undefined;
    }
    const receive = (event: MessageEvent<unknown>): void => {
      if (event.source === element()?.contentWindow && isScrollRestored(event.data)) {
        setInPlace(true);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [returning, element]);
  useEffect(() => {
    if (!returning || !ready) {
      return undefined;
    }
    if (inPlace) {
      shown.current();
      return undefined;
    }
    const timer = window.setTimeout(() => shown.current(), CANVAS_RELEASE_LIMITS.scrollSettleMs);
    return () => window.clearTimeout(timer);
  }, [returning, ready, inPlace]);
}

/**
 * Keeps the newest click made while the page a person asked for was not on show (`covered`), and hands it to that page
 * when it is: the page then answers it as a click made on itself (electron/preload/frameRelease.ts). The point is in
 * the frame's own CSS pixels, whatever the canvas is scaled to.
 */
function useHeldPress(frame: {
  readonly covered: boolean;
  readonly element: () => HTMLIFrameElement | undefined;
}): (event: React.MouseEvent<HTMLDivElement>) => void {
  const { covered, element } = frame;
  const held = useRef<{ readonly x: number; readonly y: number; readonly atMs: number } | undefined>(undefined);
  useEffect(() => {
    if (covered) {
      return;
    }
    const press = held.current;
    held.current = undefined;
    if (press !== undefined && performance.now() - press.atMs <= HELD_PRESS_MS_MAX) {
      // The point says nothing about the editor, so it needs no target origin of its own.
      element()?.contentWindow?.postMessage({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: press.x, y: press.y }, '*');
    }
  }, [covered, element]);
  return useCallback((event: React.MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0) {
      return;
    }
    const catcher = event.currentTarget;
    const box = catcher.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) {
      return;
    }
    held.current = {
      x: ((event.clientX - box.left) / box.width) * catcher.offsetWidth,
      y: ((event.clientY - box.top) / box.height) * catcher.offsetHeight,
      atMs: performance.now(),
    };
  }, []);
}
