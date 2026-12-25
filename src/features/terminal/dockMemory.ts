// The dock's tabs across the editor's rest (src/lib/keptState.ts). A tab is its id, which the shell behind it on the
// server is known by, and the names it is labelled with. The command a tab was opened with is left behind: it has run,
// and running it again would start a second shell.
import { toArray, toRecord } from '../../../shared/core/record';
import { offerKept, takeKept } from '../../lib/keptState';

const NAME = 'terminal.tabs';

interface KeptTab {
  readonly id: string;
  readonly oscTitle: string;
  readonly processName: string;
}

export interface DockTabs {
  readonly projectPath: string;
  readonly tabs: readonly KeptTab[];
  readonly activeId: string | undefined;
  readonly nextNumber: number;
}

export function offerDockTabs(read: () => DockTabs): () => void {
  return offerKept(NAME, () => {
    const dock = read();
    return dock.tabs.length === 0 ? undefined : { ...dock, tabs: dock.tabs.map(({ id, oscTitle, processName }) => ({ id, oscTitle, processName })) };
  });
}

/** The tabs kept for `projectPath`, once. */
export function takeDockTabs(projectPath: string): DockTabs | undefined {
  const kept = toRecord(takeKept(NAME));
  const nextNumber = kept?.['nextNumber'];
  if (kept?.['projectPath'] !== projectPath || typeof nextNumber !== 'number') {
    return undefined;
  }
  const tabs = (toArray(kept['tabs']) ?? []).flatMap((input): KeptTab[] => {
    const tab = toRecord(input);
    const id = tab?.['id'];
    const oscTitle = tab?.['oscTitle'];
    const processName = tab?.['processName'];
    return typeof id === 'string' && typeof oscTitle === 'string' && typeof processName === 'string' ? [{ id, oscTitle, processName }] : [];
  });
  const activeId = kept['activeId'];
  return { projectPath, tabs, activeId: typeof activeId === 'string' ? activeId : undefined, nextNumber };
}
