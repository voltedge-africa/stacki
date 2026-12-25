// What a page that came back from rest starts with, read by the state hooks as they first run, so the first frame has
// the panels, breakpoint and undo history the person left (src/app/state/appRest.ts restores the rest).
import { restReturn } from '../../lib/restState';
import { toDigest } from '../../../shared/core/brand';
import type { RestStep } from '../../../shared/ipc/restRecord';
import type { AppHistory, HistoryEntry, LeftTab, RightTab } from '../appTypes';
import { seededLeftTabOf } from '../model/seededLeftTab';

/** The left panel as it was: `tab` undefined is a closed panel. Undefined altogether on an ordinary start. */
export function restoredLeftTab(): { readonly tab: LeftTab } | undefined {
  const view = restReturn()?.view;
  if (view === undefined) {
    return undefined;
  }
  if (view.leftTab === undefined || view.leftTab === 'ai') {
    return { tab: view.leftTab };
  }
  return { tab: seededLeftTabOf(view.leftTab).tab };
}

export function restoredRightTab(): RightTab | undefined {
  return restReturn()?.view.rightTab;
}

export function restoredHistory(): AppHistory {
  const history = restReturn()?.history;
  const step = ({ applied, label }: RestStep): HistoryEntry => ({
    kind: 'edits',
    record: { outcome: { tag: 'applied', applied: applied.map((write) => ({ checksum: toDigest(write.checksum), inverse: write.inverse })) } },
    ...(label === undefined ? {} : { label }),
  });
  return { past: history?.past.map(step) ?? [], future: history?.future.map(step) ?? [], lastPush: 0, lastKey: undefined };
}
