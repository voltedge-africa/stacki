// The project window's chunk. The window (the editing state, the editor shell, the canvas, the style engine, the
// binding picker's models) is most of the renderer's code, and the start screen shows none of it: it is fetched when a
// project is chosen, in the same moment main is asked for the project itself (state/projectOpening.ts), or on the press
// that precedes a click on a recent one (App.tsx), and never ahead of that. A window that owes a project awaits it before its first render (src/main.tsx), so the first frame is
// the real shell.
import { importWithMessages } from '../../lib/i18n/desktopCatalogs';

type ProjectAppModule = typeof import('../ProjectApp');

let loaded: ProjectAppModule | undefined;

export function loadShell(): Promise<ProjectAppModule> {
  return importWithMessages(() => import('../ProjectApp')).then((module) => {
    loaded = module;
    return module;
  });
}

/**
 * Asks for what the project needs from the server (state/projectOpening.ts) beside the window's code. That module is
 * fetched here, not imported: its contracts are no part of a start screen. A failure is left for the window, which asks
 * for each thing itself and reports it.
 */
export function startProject(projectPath: string): Promise<void> {
  return import('../state/projectOpening').then(
    (opening) => opening.giveHeadStart(projectPath),
    () => undefined,
  );
}

/** The chunk's module once it has loaded, for a window that awaited it: its first render draws the shell itself. */
export function loadedShell(): ProjectAppModule | undefined {
  return loaded;
}
