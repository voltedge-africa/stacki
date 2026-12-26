// The renderer's start, as `performance.mark`s any profiler or test can read. Nothing is fetched here: what a cold start
// does not show (the project's code, the Settings dialog) loads when it is asked for (docs/startup.md).
//
// Marks (durations since navigation start, in the Performance panel's User Timing track):
//   webstudio:html-parsed    the document is parsed (an inline script in index.html).
//   webstudio:shell-painted  React's first frame has been handed to the compositor.
//   webstudio:interactive    the renderer went idle after that: input is handled at once.
//   webstudio:project-ready  an opened project's pages are scanned and the first page selected.
import { assert } from '../../shared/core/assert';
import { reportFirstFrame } from '../lib/bootSeed';
import { whenIdle } from '../lib/idleWork';

export type RendererMark = 'webstudio:shell-painted' | 'webstudio:interactive' | 'webstudio:project-ready';

/** Records a mark once; the second call for the same name is ignored so a reopen does not move it. */
export function markRenderer(name: RendererMark): void {
  if (performance.getEntriesByName(name).length === 0) {
    performance.mark(name);
  }
}

/** After the first frame paints: marks it, then, when idle, marks interactive. */
export function runAfterFirstPaint(): void {
  assert(typeof requestAnimationFrame === 'function', 'startupMarks: a renderer has animation frames');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      markRenderer('webstudio:shell-painted');
      // The first real frame is on its way to the screen: main shows the window (nothing was drawn in front of it).
      reportFirstFrame();
      whenIdle(() => {
        markRenderer('webstudio:interactive');
        console.debug(describeRendererStart());
      });
    });
  });
}

/** One debug line of durations, in whole milliseconds. */
function describeRendererStart(): string {
  const entries = performance
    .getEntriesByType('mark')
    .filter((entry) => entry.name.startsWith('webstudio:'))
    .map((entry) => `${entry.name.slice('webstudio:'.length)}=${Math.round(entry.startTime)}ms`);
  return `[startup] renderer ${entries.join(' ')}`;
}
