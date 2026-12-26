// A project's window: the whole editing state, the editor shell around it, and Settings with what only a project has.
//
// Why apart from App.tsx: this state is most of the interface's code (the page model, the property edits, the canvas,
// history), and the start screen has no project to edit. It loads with the shell (shell/lazyShell.ts) when a project is
// chosen. It lives as long as the window's page does: leaving a project reloads the window (state/appLifecycle.ts
// leaveProject), so nothing here ever changes to another project or back to none.
import { useCallback, useMemo } from 'react';
import { useDesktopDefaultsCanvas } from './state/useDesktopDefaultsCanvas';
import { useComponentEditing, type ComponentEditingLookup } from './state/useComponentEditing';
import Settings from './settings/LazySettings';
import { useProjectRoles } from './roles/useProjectRoles';
import { DependencyInstallHost } from '../features/dependencies/DependencyInstallHost';
import { type ProjectIdentity } from './appTypes';
import { useAppScope } from './state/appComposers';
import type { ProjectOpening } from './state/projectOpening';
import type { Toasts } from './state/useToasts';
import ProjectWindow, { type BindContext, type CanvasRoute } from './shell/ProjectWindow';
import { useBootSnapshotWriter } from './boot/useBootSnapshotWriter';
import { assert } from '../../shared/core/assert';
import { componentRuleFile } from '../../shared/properties/componentAccess';
import type { ScanComponent } from '../../shared/properties/projectScan';
import type { DataHomeHost } from '../features/props/dataHome/dataHomeHost';
import { CodeFormatProject } from '../ui/codeFormat/projectFormatting';

export interface ProjectAppProps {
  readonly opening: ProjectOpening;
  /** The window's own toasts, kept from the start screen (state/useToasts.ts). */
  readonly toasts: Toasts;
}

export default function ProjectApp({ opening, toasts }: ProjectAppProps) {
  const scope = useAppScope(opening, toasts);
  const actions = useUiActions(scope);
  const defaultsCanvas = useDesktopDefaultsCanvas(scope);
  const { project } = scope;
  assert(project !== undefined, 'ProjectApp: the window has a project from its first render');
  const componentEditing = useComponentEditing(project.path, scope.scan.components);
  // The project's role (.webstudio/roles.json and the signed-in GitHub user) drives what the UI shows.
  useProjectRoles(project.path);
  // Keeps the next session's first frame real (src/app/boot): the page list, the open page and the left panel.
  useBootSnapshotWriter({ project, scan: scope.scan, pageName: scope.currentPage?.name, leftTab: scope.leftTab });
  const componentFiles = useMemo(() => componentFilesOf(scope.insertables), [scope.insertables]);
  const app: AppView = {
    ...scope,
    ...actions,
    defaultsCanvas,
    componentEditing,
    setSelectedId: defaultsSelection(scope, defaultsCanvas),
  };
  return (
    // Every code editor formats for the open project (docs/formatting.md).
    <CodeFormatProject.Provider value={project.path}>
      <ProjectWindow app={app} project={project} />
      <Settings
        projectPath={project.path}
        previewURL={app.devStatus === 'on' ? app.devUrl : undefined}
        pages={{ folder: app.scan.pagesFolder ?? 'src/pages', configFile: app.scan.astroConfig }}
        onOpenFile={(rel) => void app.openProjectFile(rel)}
        onRecordUndo={app.pushCommand}
        componentFiles={componentFiles}
      />
      {/* Installs the project's packages when it opens without them (shared/ipc/dependencyInstall.ts). */}
      <DependencyInstallHost projectPath={project.path} />
    </CodeFormatProject.Provider>
  );
}

/** The project files of the components the palette lists, which a role's hidden components are keyed by. */
function componentFilesOf(components: readonly ScanComponent[]): readonly string[] {
  const files = components.flatMap((component) => {
    const file = componentRuleFile(component);
    return file === undefined ? [] : [file];
  });
  return [...new Set(files)];
}

type AppScope = ReturnType<typeof useAppScope>;
export type AppView = AppScope &
  ReturnType<typeof useUiActions> & {
    readonly defaultsCanvas: ReturnType<typeof useDesktopDefaultsCanvas>;
    /** How each component's text is edited (.webstudio/components.json lineBreaks, richText). */
    readonly componentEditing: ComponentEditingLookup;
  };
export type ShellView = AppView &
  CanvasRoute & {
    readonly bindContext: BindContext;
    readonly project: ProjectIdentity;
    /** Where a bound value is kept and how to open it there (desktopDataHomes.ts); undefined with no file open. */
    readonly dataHomes: DataHomeHost | undefined;
  };

// A void callback over an async action, for props typed to return nothing: the child
// never reads the promise, so a failure the action did not handle itself is reported.
function useVoidAction<Args extends readonly unknown[]>(
  report: (error: unknown) => void,
  action: (...args: Args) => Promise<unknown>,
): (...args: Args) => void {
  return useCallback(
    (...args: Args) => {
      void action(...args).catch(report);
    },
    [report, action],
  );
}

// The async actions the panels call as plain callbacks, each as stable as the action.
function useUiActions(scope: AppScope) {
  const { reportFailure: report } = scope;
  const onSelectPage = useVoidAction(report, scope.selectPage);
  const onSelectRoute = useVoidAction(report, scope.selectRoute);
  const onCreatePage = useVoidAction(report, scope.createPage);
  const onMovePage = useVoidAction(report, scope.movePageTo);
  const onRenamePageFolder = useVoidAction(report, scope.renamePageFolder);
  const onChangeLayout = useVoidAction(report, scope.changeLayout);
  const onDropComponent = useVoidAction(report, scope.addComponent);
  const onPasteNode = useVoidAction(report, scope.pasteNode);
  const onCodeChange = useVoidAction(report, scope.changeCodeSource);
  const onCreateComponent = useVoidAction(report, scope.createComponentFromSelection);
  const onPreviewCommit = useVoidAction(report, scope.previewCommit);
  const onExitCommitPreview = useVoidAction(report, scope.exitCommitPreview);
  const onOpenAssetFile = useVoidAction(report, scope.openAssetFile);
  const onOpenSymbol = useVoidAction(report, scope.openSymbolFile);
  return {
    onSelectPage,
    onSelectRoute,
    onCreatePage,
    onMovePage,
    onRenamePageFolder,
    onChangeLayout,
    onDropComponent,
    onPasteNode,
    onCodeChange,
    onCreateComponent,
    onPreviewCommit,
    onExitCommitPreview,
    onOpenAssetFile,
    onOpenSymbol,
  };
}

function defaultsSelection(scope: AppScope, canvas: AppView['defaultsCanvas']): AppScope['setSelectedId'] {
  return (input) => {
    const id = typeof input === 'function' ? input(scope.selectedId) : input;
    if (canvas.isOpen && canvas.state.kind !== 'idle') {
      const path = scope.pathFor(id);
      const root = canvas.state.session.targetPath;
      if (path !== root && !path?.startsWith(root + '.')) {
        return;
      }
    }
    scope.setSelectedId(id);
  };
}
