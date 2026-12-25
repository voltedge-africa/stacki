// The editor rests in a fresh page process, and nothing is lost (openspec resource-budget; docs/plans/thin-client.md).
//
// A page's engine never gives back what it has used, so a resting editor is not the same page holding less: it is
// another page. When the page rests (src/lib/pageIdle.ts) and nothing on screen is beyond restoring, the editor hands
// the server a record of where it stands (shared/ipc/restRecord.ts) and is replaced by a still of itself
// (electron/http/restRoute.ts). The first sign it is wanted brings it back, and the new page restores the record.
//
// The rule for what may rest is an allow list: a state this module does not know how to restore keeps the editor awake.
// The undo history crosses as data (shared/ipc/storedStep.ts): every recorded step says what it is.
import { readKept } from '../../lib/keptState';
import { useTranslate } from '../../lib/i18n/useTranslate';
import { setStepContext } from '../model/storedSteps';
import { followPages } from '../model/followPages';
import { useEffect, useRef, useState } from 'react';
import type { RestRecord, RestSelection, RestStep, RestStill } from '../../../shared/ipc/restRecord';
import { PAGE_ROUTES } from '../../../shared/ipc/wireProtocol';
import { keepRestRecord, takeRestRecord } from '../../ipc/pageRestBridge';
import { clientKind } from '../../lib/clientPlatform';
import { projectRelativePath } from '../../lib/projectPath';
import { nodeIdAt, nodePaths } from '../../lib/nodePaths';
import { PAGE_IDLE_LIMITS, pageRest, subscribePageRest } from '../../lib/pageIdle';
import { bridgeCallsInFlight, readNavigatorRows, restReturn, setRestReturn, writeNavigatorRows } from '../../lib/restState';
import { domBlocker, watchFields, type FieldWatch } from '../../features/pageRest/domBlockers';
import { readScrolls, writeScrolls, type KeptScroll } from '../../features/pageRest/scrolls';
import { editorStill } from '../../features/pageRest/still';
import { takeRestPress } from '../../features/pageRest/restReturn';
import { bringTerminalsBack, putTerminalsAway } from '../../features/terminal/terminalRuntime';
import { askForStill, nextReleaseAsk } from '../../features/preview/canvasRelease';
import { CANVAS_RELEASE_MESSAGE } from '../../../shared/properties/canvasRelease';
import { aiState } from '../../features/ai/aiStore';
import type { ShellView } from '../App';
import type { LeftTab } from '../appTypes';

const REST_LIMITS = {
  /** How often a resting page that something kept awake looks again: a save or a reply ends without any input. */
  retryMs: 1_000,
  /** Between looks while the restored page is not there yet. */
  restoreStepMs: 50,
} as const satisfies Record<string, number>;

/** The left panels whose state a new page brings back; a closed panel too. */
const RESTING_TABS: ReadonlySet<LeftTab> = new Set<LeftTab>([
  undefined,
  'navigator',
  'elements',
  'pages',
  'components',
  'assets',
  'variables',
  'selectors',
  'ai',
]);

/**
 * A call that only asks: a new page asks again, so an unanswered one is no work a rest could lose (git's status and the
 * selector usage can take many seconds, and the preview's probe repeats). Any other call unanswered keeps the editor
 * awake, a new one of these names too until it is listed here.
 */
const ASKS = /:(read|list|probe|scan|inspect|diagnose|check|classes|metadata)|(Status|Usage|List|Info)$/;

type RestBlocker = string;

/** What in the editor's own state keeps it awake; undefined when nothing does. */
function appBlocker(app: ShellView): RestBlocker | undefined {
  const page = app.pageState;
  if (app.currentPage?.kind !== 'page' || app.editStack.length > 1 || page === undefined || !page.editable) {
    return 'not-a-page';
  }
  if (app.devStatus !== 'on' || app.busy !== undefined) {
    return 'busy';
  }
  if (page.save.tag !== 'clean' || app.propertySave.saving.current) {
    return 'saving';
  }
  const unanswered = bridgeCallsInFlight().find((channel) => !ASKS.test(channel));
  if (unanswered !== undefined) {
    return `call:${unanswered}`;
  }
  if (app.inPreview || app.previewRef !== undefined) {
    return 'preview';
  }
  if (app.codeWin !== undefined || app.insertOpen || app.assetPick !== undefined) {
    return 'window';
  }
  if (!RESTING_TABS.has(app.leftTab) || app.varsGroup !== undefined) {
    return 'panel';
  }
  const chats = aiState();
  if ([...chats.views.values()].some((view) => view.running !== undefined) || [...chats.queue.values()].some((queued) => queued.length > 0)) {
    return 'chat-running';
  }
  if ([...chats.drafts.values()].some((draft) => draft.attachments.length > 0)) {
    return 'chat-attachments';
  }
  return restSteps(app) === undefined ? 'undo-step' : undefined;
}

/** The undo history as data, or undefined while a step of it is still waiting for its write. */
function restSteps(app: ShellView): RestRecord['history'] | undefined {
  const { past, future } = app.historyRef.current;
  let whole = true;
  const steps = (entries: typeof past): RestStep[] =>
    entries.flatMap((entry): RestStep[] => {
      if (entry.kind === 'cmd') {
        return [{ kind: 'command', step: entry.stored(), label: entry.label, labelRef: entry.labelRef }];
      }
      const { outcome } = entry.record;
      if (outcome.tag === 'pending') {
        whole = false;
        return [];
      }
      // A step with nothing of its own (folded, dropped) is passed over by undo, and need not cross.
      return outcome.tag === 'applied' ? [{ kind: 'edits', applied: outcome.applied, label: entry.label, files: entry.files?.stored() }] : [];
    });
  const history = { past: steps(past), future: steps(future) };
  return whole ? history : undefined;
}

/** Whether this window may rest at all, now: the shell's always; a browser's tab only when nobody can see it. */
function mayRestHere(): boolean {
  const client = clientKind();
  return client === 'shell' || (client === 'tab' && document.visibilityState === 'hidden');
}

function canvasFrame(): HTMLIFrameElement | undefined {
  return document.querySelector<HTMLIFrameElement>('iframe[src$="#avb-design"]:not([aria-hidden="true"])') ?? undefined;
}

/** The canvas's picture; `held` when its page says it cannot come back exactly, or cannot say. */
async function canvasStill(): Promise<{ readonly frame: Element; readonly picture: string } | 'held'> {
  // Already let go and pictured (canvasRelease.ts): the same question was asked and answered.
  const released = document.querySelector<HTMLImageElement>('img.canvas-still');
  if (released !== null) {
    return { frame: released, picture: released.src };
  }
  const frame = canvasFrame();
  const still = frame === undefined ? undefined : await askForStill(frame, nextReleaseAsk(), 'rest');
  return frame === undefined || still === undefined ? 'held' : { frame, picture: still.picture };
}

function recordOf(app: ShellView, still: RestStill): RestRecord | undefined {
  const history = restSteps(app);
  const page = app.currentPage;
  const state = app.pageState;
  if (history === undefined || page === undefined || page.kind !== 'page' || state === undefined || !state.editable) {
    return undefined;
  }
  const { customWidth, customHeight } = app.previewDimensions;
  return {
    projectPath: app.project.path,
    page: { file: projectRelativePath(app.project.path, page.path, window.avb.platform), route: app.pageUrlPath ?? page.route ?? '/' },
    selection: selectionOf(app.selectedId, state.model.nodes),
    history,
    view: {
      leftTab: app.leftTab,
      rightTab: app.rightTab,
      device: app.device,
      customWidth,
      customHeight,
      navigator: readNavigatorRows(),
      kept: readKept(),
      scrolls: readScrolls(document),
    },
    still,
  };
}

function selectionOf(id: string | undefined, nodes: Parameters<typeof nodePaths>[0]): RestSelection | undefined {
  if (id === undefined) {
    return undefined;
  }
  const indexes = nodePaths(nodes).get(id);
  return indexes === undefined ? { kind: 'named', id } : { kind: 'path', indexes };
}

/** Lets the page go when it rests and nothing is in the way. Runs while a project's window is up. */
export function useGoToRest(app: ShellView): void {
  const latest = useRef(app);
  latest.current = app;
  useEffect(() => {
    if (clientKind() === 'electron') {
      return undefined;
    }
    const id = window.crypto.randomUUID();
    const fields = watchFields(document);
    let pointerDown = false;
    const down = (): void => {
      pointerDown = true;
    };
    const up = (): void => {
      pointerDown = false;
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    let attempt: 'none' | 'running' = 'none';
    let again: ReturnType<typeof setInterval> | undefined;
    const tryToRest = (): void => {
      if (attempt === 'running' || pageRest() !== 'resting' || pointerDown || restReturn() !== undefined) {
        return;
      }
      attempt = 'running';
      void goToRest(latest, fields, id)
        .catch((error: unknown) => console.warn('[rest] the editor stays awake:', error))
        .finally(() => {
          attempt = 'none';
        });
    };
    const leave = subscribePageRest(() => {
      clearInterval(again);
      if (pageRest() === 'resting') {
        tryToRest();
        again = setInterval(tryToRest, REST_LIMITS.retryMs);
      }
    });
    return () => {
      leave();
      clearInterval(again);
      fields.stop();
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
    };
  }, []);
}

async function goToRest(app: { readonly current: ShellView }, fields: FieldWatch, id: string): Promise<void> {
  // What holds the editor awake is written on the document: the first thing anyone asking "why is it still awake" needs.
  const blocked = (): boolean => {
    const reason = mayRestHere() ? (appBlocker(app.current) ?? domBlocker(document, fields)) : 'visible-tab';
    document.documentElement.dataset['restHeld'] = reason ?? '';
    return reason !== undefined;
  };
  if (blocked()) {
    return;
  }
  const canvas = await canvasStill();
  // Asked again: a person, or the server, may have done something while the picture was drawn.
  if (pageRest() !== 'resting' || blocked()) {
    return;
  }
  if (canvas === 'held') {
    document.documentElement.dataset['restHeld'] = 'canvas';
    return;
  }
  const record = recordOf(app.current, editorStill(document, canvas));
  if (record === undefined) {
    return;
  }
  // A shell runs on while the page is away once the server knows no view is left to wait for (terminalView.ts).
  if (!(await putTerminalsAway())) {
    document.documentElement.dataset['restHeld'] = 'terminal';
    bringTerminalsBack();
    return;
  }
  const by = await keepRestRecord(id, record);
  if (by === 'fresh') {
    bringTerminalsBack();
    return;
  }
  if (pageRest() !== 'resting') {
    bringTerminalsBack();
    await takeRestRecord(id);
    return;
  }
  // The stock shell starts a fresh process only for a document that isolates itself (restRoute.ts).
  window.location.replace(`${PAGE_ROUTES.rest}?id=${id}${clientKind() === 'shell' ? '&isolate=1' : ''}`);
}

// What a step brought back from data needs of this window (model/storedSteps.ts).
function useStepContext(app: ShellView): void {
  const translate = useTranslate();
  const latest = useRef(app);
  latest.current = app;
  setStepContext({
    translate,
    rescan: async () => {
      window.dispatchEvent(new Event('stacki:pages-renamed'));
      await latest.current.rescan(latest.current.project.path);
    },
    completePropertySave: () => latest.current.completePropertySave(),
    follow: (follow, direction) => followPages(latest.current, follow, direction),
  });
}

/**
 * Restores what the first render could not (restoredView.ts did the rest): the page, the selection, the Navigator's
 * rows and the scrolled panels. Returns the still to show over the editor until that is done.
 */
export function useRestRestore(app: ShellView): RestStill | undefined {
  useStepContext(app);
  const [record] = useState(restReturn);
  const [done, setDone] = useState(record === undefined);
  const step = useRef<'page' | 'opening' | 'selection' | 'canvas'>('page');
  const { scan, currentPage, pageState, renderedPaths, selectPage, setSelectedId, setLinkedEntry, project } = app;

  useEffect(() => {
    if (done || record === undefined || scan.pages.length === 0 || currentPage === undefined) {
      return;
    }
    const target = scan.pages.find((page) => projectRelativePath(project.path, page.path, window.avb.platform) === record.page?.file);
    if (target !== undefined && currentPage.path !== target.path) {
      if (step.current === 'page') {
        step.current = 'opening';
        if (target.route.includes('[') && record.page !== undefined) {
          setLinkedEntry({ pagePath: target.path, route: record.page.route });
        }
        void selectPage(target).catch(() => setDone(true));
      }
      return;
    }
    if (pageState === undefined || !pageState.editable) {
      return;
    }
    if (step.current !== 'canvas') {
      step.current = 'canvas';
      const { selection } = record;
      if (selection !== undefined) {
        setSelectedId(selection.kind === 'named' ? selection.id : nodeIdAt(pageState.model.nodes, selection.indexes));
      }
      writeNavigatorRows(record.view.navigator);
    }
    if (renderedPaths !== undefined) {
      setDone(true);
    }
  }, [done, record, scan, currentPage, pageState, renderedPaths, selectPage, setSelectedId, setLinkedEntry, project.path]);

  // Ends: the restore says it is done, or the wait for a page that never comes does.
  useEffect(() => {
    if (done) {
      return undefined;
    }
    const timer = setTimeout(() => setDone(true), PAGE_IDLE_LIMITS.returnMsMax);
    return () => clearTimeout(timer);
  }, [done]);

  useEffect(() => {
    if (!done || record === undefined) {
      return undefined;
    }
    setRestReturn(undefined);
    pressAgain();
    return keepScrolling(record.view.scrolls);
  }, [done, record]);

  return done ? undefined : record?.still;
}

// Panels draw their lists after they mount, so a region is put back as soon as it is long enough, for a while.
function keepScrolling(scrolls: readonly KeptScroll[]): () => void {
  let left = scrolls;
  let turns = PAGE_IDLE_LIMITS.returnMsMax / REST_LIMITS.restoreStepMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const turn = (): void => {
    left = writeScrolls(document, left);
    turns -= 1;
    if (left.length > 0 && turns > 0) {
      timer = setTimeout(turn, REST_LIMITS.restoreStepMs);
    }
  };
  turn();
  return () => clearTimeout(timer);
}

// The press made on the resting page lands where it was aimed, on the editor that now stands there.
function pressAgain(): void {
  const press = takeRestPress();
  if (press === undefined) {
    return;
  }
  const target = document.elementFromPoint(press.x, press.y);
  if (target instanceof HTMLIFrameElement) {
    const box = target.getBoundingClientRect();
    const scale = box.width / Math.max(target.offsetWidth, 1);
    target.contentWindow?.postMessage({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: (press.x - box.left) / scale, y: (press.y - box.top) / scale }, '*');
  } else if (target instanceof HTMLElement) {
    target.click();
  }
}
