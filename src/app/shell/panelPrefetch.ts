// Readies the left-rail panels' data after a project opens, so the first open of
// each paints its finished content.
//
// Why: a panel whose data is cached per project (usePanelData) painted its
// loading skeleton on its first open until its first read came back, then swapped
// in the list. Later opens were fine because by then the cache was warm. This
// warms it ahead of the first open instead.
//
// Data only, never code. The pass used to fetch every panel's chunk and the Astro
// grammar too, 2 MB of JavaScript parsed in every session for panels most of them
// never open. A chunk comes from this computer in milliseconds when its panel is
// opened (appPanels.ts); what a panel waits on is main reading the project.
//
// A second open must not flicker either. Panels unmount when another one opens
// (they are not kept mounted hidden: see LeftPanel in AppShell.tsx for why), so
// each one opens on its last data, kept per project outside the panel, and
// reads again in place. This pass fills those caches before the first open.
//
// Work is bounded: one pass per project open (and one timeline read per branch
// and head), run one step at a time after a delay and then only when the
// renderer is idle (src/lib/idleWork.ts), so it never competes with the dev
// server start, the first page render or the user's own input. Closing the
// project cancels the rest.
//
// Desktop (AppShell.tsx) and Studio (its Editor.tsx, which vendors this file) both
// run it. The host passes the reads of panels only it has (Desktop's Instructions
// and Apps; Studio's Astro grammar, which it fetches over the network).
import { prewarmVariables } from '../../features/variables/variableCache';
import { prewarmCmsCatalog, prewarmCmsConnections } from '../../features/cms/cmsCatalog';
import { prewarmAssetListing } from '../../features/assets/assetListingCache';
import { prewarmTimeline } from '../../features/history/timelineCache';
import { queueIdleWork } from '../../lib/idleWork';
import { assert } from '../../../shared/core/assert';

// After the dev server and the page have had the machine to themselves for a
// moment, but before most people reach for a second panel.
const PREFETCH_DELAY_MS = 1_500;
/** The host's own panel reads in one pass: Desktop has four. */
export const PREFETCH_HOST_READS_MAX = 6;
/** Four shared panel reads and the host's: one pass never does more. */
const PREFETCH_STEPS_MAX = 4 + PREFETCH_HOST_READS_MAX;

export interface PanelPrefetch {
  /** The key the panels read the project under: Desktop's folder path, Studio's `studio`. */
  readonly projectPath: string;
  /** The first reads of panels only this host has, each into the cache its panel opens on. */
  readonly hostReads: ReadonlyArray<() => Promise<void>>;
}

/** Makes the panels' first reads. Returns a cancel. */
export function prefetchPanels({ projectPath, hostReads }: PanelPrefetch): () => void {
  assert(projectPath.length > 0, 'prefetchPanels: a project is open');
  assert(hostReads.length <= PREFETCH_HOST_READS_MAX, 'prefetchPanels: the host reads are bounded');
  // Each step is its own read; a step that fails leaves its panel to read, and
  // report, for itself when it opens.
  const steps: ReadonlyArray<() => Promise<void>> = [
    () => prewarmVariables(projectPath),
    () => prewarmAssetListing(projectPath),
    () => prewarmCmsCatalog(projectPath),
    () => prewarmCmsConnections(projectPath),
    ...hostReads,
  ];
  assert(steps.length <= PREFETCH_STEPS_MAX, 'prefetchPanels: the pass is bounded');
  return queueLater(steps);
}

/** Reads the Git panel's first page of history for the branch and head the project is on. Returns a cancel. */
export function prefetchTimeline(projectPath: string, branch: string | undefined, head: string | undefined): () => void {
  assert(projectPath.length > 0, 'prefetchTimeline: a project is open');
  return prefetchLater(() => prewarmTimeline(projectPath, branch, head));
}

/**
 * One read on its own, after the same delay and at an idle moment, for data a panel draws that is not one of the
 * pass's panel reads (the Git panel's history for its branch, Desktop's Sanity detection in the CMS panel). Returns a cancel.
 */
export function prefetchLater(read: () => Promise<void>): () => void {
  return queueLater([read]);
}

// Best effort: a panel whose read failed here reads again when it opens, and
// reports the failure there, where the user can act on it.
function queueLater(steps: ReadonlyArray<() => Promise<void>>): () => void {
  assert(steps.length > 0, 'prefetch: there is something to fetch');
  let cancels: ReadonlyArray<() => void> = [];
  const timer = setTimeout(() => {
    cancels = steps.map((step) => queueIdleWork(step));
  }, PREFETCH_DELAY_MS);
  return () => {
    clearTimeout(timer);
    for (const cancel of cancels) {
      cancel();
    }
  };
}
