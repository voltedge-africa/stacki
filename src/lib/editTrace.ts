// The stage trace for edits made in the app (shared/core/stageTrace.ts), off unless asked for.
// Turn it on from the console with `localStorage.setItem('webstudio.trace', 'edits')` (or `'edits renders'`, renderTrace.tsx) and reload; read it
// with `window.webstudioEditTrace()`. Off, every call is the shared no-op and costs a call.

import { createStageTrace, stageDurations, STAGE_TRACE_OFF, type StageTrace } from '../../shared/core/stageTrace';

function requested(): boolean {
  try {
    return (window.localStorage.getItem('webstudio.trace') ?? '').split(/[\s,]+/).includes('edits');
  } catch {
    return false;
  }
}

const epochMs = (): number => performance.timeOrigin + performance.now();

export const editTrace: StageTrace = requested() ? createStageTrace({ enabled: true, clock: epochMs }) : STAGE_TRACE_OFF;

if (editTrace.enabled) {
  Object.defineProperty(window, 'webstudioEditTrace', {
    configurable: true,
    value: () => editTrace.runs().map((run) => ({ label: run.label, stages: stageDurations(run) })),
  });
}
