// The canvas follows a page a step moved or removed, after the step (or its undo) has written and the scan is fresh.
import type { PageFollow } from '../../../shared/ipc/storedStep';
import { isHomePage } from '../../../shared/properties/pageSettings';
import type { ShellView } from '../App';

export async function followPages(app: ShellView, follow: PageFollow, direction: 'undo' | 'redo'): Promise<void> {
  const current = app.currentScanPage?.name;
  const result = await app.rescan(app.project.path);
  const moves = direction === 'redo' ? follow.moves : follow.moves.map((move) => ({ from: move.to, to: move.from }));
  const moved = moves.find((move) => move.from === current)?.to;
  const gone = current !== undefined && !result.pages.some((page) => page.name === current);
  const wanted = moved ?? (direction === 'undo' ? follow.back : follow.forward);
  const next = result.pages.find((page) => page.name === wanted) ?? (gone ? result.pages.find((page) => isHomePage(page.name)) : undefined);
  if (next !== undefined) {
    app.onSelectPage(next);
  }
}
