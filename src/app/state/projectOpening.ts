// The project a window is opening, and the head start it gets.
//
// The project window's code loads when a project is chosen (shell/lazyShell.ts). What the project needs from main does not
// wait for it: the watch, the dev server and the scan are asked for in the same moment, and the window takes the answers
// over when it mounts (`takeHeadStart`). So choosing a project costs the longer of the two, not their sum.
import type { ScanResult } from '../../../shared/properties/projectScan';
import type { IpcResults } from '../../../shared/ipc/ipcResults';
import { assert } from '../../../shared/core/assert';
import { addRecentProject, startProjectPreview, watchProject } from '../../ipc/appBridge';
import { scanProject } from '../../ipc/bridge';
import type { ProjectIdentity } from '../appTypes';

export interface ProjectOpening {
  readonly project: ProjectIdentity;
  /**
   * `resume`: the window came up owing this project (a reload, a pick from the menu), so it keeps the layout and page it
   * had. `fresh`: chosen on the start screen, so it starts on the navigator and the home page.
   */
  readonly kind: 'resume' | 'fresh';
}

interface HeadStart {
  readonly recent: Promise<void>;
  readonly watch: Promise<boolean>;
  readonly preview: Promise<IpcResults['dev:start']>;
  readonly scan: Promise<ScanResult>;
}

/** What was asked for ahead of the project window, each part handed over once. */
let headStart: { readonly projectPath: string; readonly parts: Partial<HeadStart> } | undefined;

export function projectIdentityOf(projectPath: string): ProjectIdentity {
  assert(projectPath.length > 0, 'projectIdentityOf: a project has a folder');
  return { path: projectPath, name: projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath };
}

/** Asks main for everything a chosen project needs first. The watch goes out first: it is what allows reads of the folder. */
export function giveHeadStart(projectPath: string): void {
  assert(projectPath.length > 0, 'giveHeadStart: a project is chosen');
  const parts: HeadStart = {
    recent: addRecentProject(projectPath),
    watch: watchProject(projectPath),
    preview: startProjectPreview(projectPath),
    scan: scanProject(projectPath),
  };
  headStart = { projectPath, parts };
  // Whoever takes a part reports its failure; until then a rejection has a handler, so it is not a stray one.
  for (const part of Object.values(parts)) {
    void Promise.resolve(part).catch(() => undefined);
  }
}

/** The answer already on its way for `projectPath`, once; undefined when there is none and the caller asks for itself. */
export function takeHeadStart<Part extends keyof HeadStart>(projectPath: string, part: Part): HeadStart[Part] | undefined {
  if (headStart?.projectPath !== projectPath) {
    return undefined;
  }
  const { [part]: taken, ...rest } = headStart.parts;
  headStart = { projectPath, parts: rest };
  return taken;
}
