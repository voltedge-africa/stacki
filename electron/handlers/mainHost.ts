// What the IPC handler modules use of the services: the registrar, the page's
// channel and dialogs, the open project, and the document actors. The services
// (core/appServices.ts) own all of it, build one host, and hand each module the
// part it declares as a Pick of this interface.
//
// Handler modules never import Electron, values or types: what they need of the
// platform is said in host/platformHost.ts, so they run the same under Electron
// and under the headless server.
import type { OpenDialogOptions, OpenDialogResult, PlatformClipboard, PlatformShell } from '../host/platformHost';
import type { DocumentActors } from '../documents/documentActors';
import type { createIpcRegistrar } from '../lib/ipcRegistrar';
import type { IpcEventSend } from '../../shared/ipc/ipcEvents';

export interface MainHost {
  readonly ipcMain: { readonly handle: ReturnType<typeof createIpcRegistrar> };
  /** Resolves a path and throws unless it is inside the open project. */
  readonly assertInProject: (filePath: string) => string;
  readonly clipboard: PlatformClipboard;
  readonly documents: DocumentActors;
  /** The app changed a project file; the canvas may need to hear of it. */
  readonly noteAppWrite: (file?: string) => void;
  /** The root of the project the app has open, or undefined when none is. */
  readonly openProject: () => string | undefined;
  /** The project the app has open, which file access is scoped to. */
  readonly noteProjectRoot: (projectPath: string) => void;
  /** The trailing-slash mode the project's dev server serves. */
  readonly readTrailingSlash: (projectPath: string) => string;
  /** Pushes to the page, when one is listening: a channel of the event registry and its payload (shared/ipc/ipcEvents.ts). */
  readonly send: IpcEventSend;
  /** The same, to every page but the one whose call is being answered. */
  readonly sendToOthers: IpcEventSend;
  /** Moves deleted files to the bin, where they can be got back from, shows a file in the file manager, and opens a web page. */
  readonly shell: Pick<PlatformShell, 'trashItem' | 'showItemInFolder' | 'openExternal'>;
  readonly showOpenDialog: (options: OpenDialogOptions) => Promise<OpenDialogResult>;
}
