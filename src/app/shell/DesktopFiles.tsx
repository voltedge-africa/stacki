// The Files panel as the rest of Desktop's window meets it: opening a file there, the marks the Git panel follows, and
// the open file's place over the canvas. The panel and the editor themselves are DesktopFilesPanes.tsx, loaded when the
// first of them is shown.
import { parseExplorerPath } from '../../../shared/ipc/fileExplorer';
import { revealInFiles } from '../../features/files/fileEditorControl';
import { useFilesView } from '../../features/files/filesState';
import { canRailTab } from '../../lib/roleAccess';
import { useCurrentRole } from '../../lib/useCurrentRole';
import type { ShellView } from '../App';
import { FilesEditor } from '../appPanels';

/**
 * What the Git panel's list of changes takes from the Files panel: a signal that moves when the marks do (so the list
 * follows an edit or a commit made anywhere), and a way to open a changed file there, for a role that has that panel.
 */
export function useGitChangesHost(app: ShellView): { readonly changesSignal: string; readonly onOpenFile: ((path: string) => void) | undefined } {
  const changesSignal = useFilesView(app.project.path).git.answer;
  return { changesSignal, onOpenFile: useOpenInFiles(app) };
}

/**
 * Opens a project file, named project-relative, in the Files panel: the panel takes the left side, the tree opens down
 * to the file and the editor shows it from its first line. The panel the person came from keeps its state, so its rail
 * button takes them back. Absent for a role without the Files panel, so the controls that would call it are not drawn.
 */
export function useOpenInFiles(app: ShellView): ((path: string) => void) | undefined {
  const role = useCurrentRole();
  const projectPath = app.project.path;
  const { setLeftTab } = app;
  if (!canRailTab(role, 'files')) {
    return undefined;
  }
  return (path: string): void => {
    setLeftTab('files');
    revealInFiles(projectPath, parseExplorerPath(path), 'file');
  };
}

/** The open file over the canvas, shown while the Files panel is the left panel and kept mounted otherwise. */
export function FilesCover({ app }: { readonly app: ShellView }) {
  return useFilesView(app.project.path).editor === undefined ? undefined : <FilesEditor app={app} />;
}
