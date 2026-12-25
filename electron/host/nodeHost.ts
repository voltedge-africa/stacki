// Plain Node as the services see it: the PlatformHost (host/platformHost.ts) of the headless server
// (electron/serve.ts), built from the replacements for Electron's own facilities in host/node/
// (docs/plans/thin-client-natives.md) and, where there is none yet, from the simplest honest answer.
//
// What is real here: the data folders (the ones Electron used, so nothing is migrated), sealed secrets, the bin,
// helper processes, a project's picture and an audit's measurements (in a browser already on the computer).
//
// What is a stand-in, each said where it is made:
//   - the system's file picker answers "cancelled" unless a native window is attached (host/shellWindow.ts): the
//     page has no picker of its own yet (host/node/nativeDialogs.ts lists folders for one);
//   - a notice that needs an answer is refused: there is no window to show it on;
//   - "show in folder" and "open in the browser" start the system's opener, which a computer without a desktop lacks;
//   - the editing commands and the microphone are the browser's own in a page, so they do nothing here, and a copy
//     the server is asked to make is refused unless a native window takes it: the clipboard is the browser's too;
//   - an attached image keeps its name without a small preview: decoding is asynchronous in host/node/imageOps.ts
//     and the transcript's preview is made synchronously;
//   - the product does not update itself.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlatformHost, PlatformPage, SecretSealer } from './platformHost';
import type { RunCommand } from './node/command';
import { createHeadlessCapture } from './node/headlessCapture';
import { appFolders, appVersion } from './node/hostPaths';
import { openSecretSealer } from './node/secretSeal';
import { createTrash } from './node/trash';
import { nodeUtility } from './node/utilityFork';
import type { NativeWindowServices } from './shellWindow';

export interface NodeHostOptions {
  /** The app's data folder; the one Electron used unless a caller keeps its own (a suite, a second copy). */
  readonly userData: string | undefined;
  /** Where the secret key is kept: the system's keyring where it has one, or always a file only this person can read. */
  readonly secretKey: 'keyring' | 'file';
  /** The folder the sources are run from: the repository in development. */
  readonly appPath: string;
  /** The pages connected to the server, which is what a window is here (electron/http/pageChannels.ts). */
  readonly page: PlatformPage;
  /** The desktop shell's window, when the server was started for one (`--shell`): the system's picker and clipboard. */
  readonly window?: NativeWindowServices;
}

/** Stops being awaited only once the secret key is found or made: a store must never be asked before that. */
export async function nodePlatformHost(options: NodeHostOptions): Promise<PlatformHost> {
  const userData = options.userData ?? appFolders().userData;
  const secrets = await sealer(userData, options.secretKey);
  const trash = createTrash();
  const capture = createHeadlessCapture();
  const quitListeners: (() => void)[] = [];
  process.once('exit', () => {
    for (const listener of quitListeners) {
      listener();
    }
  });
  return {
    // The server is run from its sources or its build folder, never from an installer's package: what "packaged"
    // switches on (the usage notice, update checks) is the desktop app's.
    build: { kind: 'development', appPath: options.appPath },
    version: () => appVersion(),
    paths: { userData: () => userData, home: () => os.homedir(), documents: () => documentsFolder() },
    systemLanguages: () => systemLanguages(process.env),
    secrets,
    shell: {
      trashItem: (target) => trash.trashItem(target),
      showItemInFolder: (target) => openWithSystem(path.dirname(target)),
      openExternal: async (url) => openWithSystem(url),
      // The Dock's and the taskbar's recent lists belong to a desktop app's icon; a server has none.
      noteRecentProject: () => undefined,
    },
    // The clipboard is the browser's, on the person's computer; a server has none to write. Refused, so the one
    // caller (the selection's file and line trail) says the copy failed instead of that it happened.
    clipboard: { writeText: options.window?.writeClipboardText ?? (() => Promise.reject(new Error('This server has no clipboard to copy to.'))) }, // i18n-ignore: an error's own text, shown as every channel failure's is.
    dialogs: {
      // Without a window, as a person who closed the picker would: the caller offers the choice again.
      showOpenDialog: options.window?.showOpenDialog ?? (async () => ({ canceled: true, filePaths: [] })),
      showMessageBox: () => Promise.reject(new Error('This server has no window to show a notice on.')), // i18n-ignore: logged by the one caller, which then goes on without the notice.
    },
    utility: nodeUtility,
    capture: {
      photographPage: async ({ url, imageWidth }) => {
        const picture = await capture.picture({ url, imageWidth });
        return picture.ok ? { ok: true, png: picture.value } : { ok: false, error: captureFailure(picture.error) };
      },
      measurePage: async ({ url, atStart, report }) => {
        const measured = await capture.measure({ url, atStart, report });
        return measured.ok ? { ok: true, measurement: measured.value.report } : { ok: false, message: captureFailure(measured.error) };
      },
    },
    page: options.page,
    lifecycle: { onWillQuit: (listener) => quitListeners.push(listener) },
    // Only macOS keeps a microphone permission per application, and there it is the browser's to ask for.
    microphone: () => ({
      platform: process.platform,
      appName: 'Stacki',
      mediaAccessStatus: () => 'unknown',
      askForAccess: async () => false,
      openExternal: async (url) => openWithSystem(url),
    }),
    updates: { current: () => ({ kind: 'idle' }), act: () => undefined },
  };
}

/**
 * The stores' sealer over host/node/secretSeal.ts. `strong` is that module's `keyFile: 'refused'`: the stores that
 * refused Linux's `basic_text` under Electron (deploy links, the Claude key) refuse a key kept by file permissions.
 */
async function sealer(userData: string, secretKey: NodeHostOptions['secretKey']): Promise<SecretSealer> {
  const opened = await (secretKey === 'keyring' ? openSecretSealer(userData) : openSecretSealer(userData, { platform: process.platform, run: noKeyring }));
  const kept = opened.crypt({ keyFile: 'accepted' });
  const guarded = opened.crypt({ keyFile: 'refused' });
  return { available: kept.available, strong: guarded.available, encrypt: kept.encrypt, decrypt: kept.decrypt };
}

/** A computer where no keyring program can be started, so the key is kept in its file: what a suite and a container need. */
const noKeyring: RunCommand = async () => ({ ok: false, error: { kind: 'not-started', code: 'ENOENT' } });

function captureFailure(failure: { readonly kind: string; readonly detail?: string }): string {
  // i18n-ignore: a log detail for the picture, and the Audits panel shows a measurement's message as it is.
  return failure.kind === 'no-browser' ? 'No Chrome, Chromium or Edge was found on this computer.' : `${failure.kind}: ${failure.detail ?? ''}`.trim();
}

/** The languages the person's session names, most preferred first: `LANGUAGE` is a list, the others one each. */
function systemLanguages(environment: NodeJS.ProcessEnv): readonly string[] {
  const named = [...(environment['LANGUAGE'] ?? '').split(':'), environment['LC_ALL'], environment['LC_MESSAGES'], environment['LANG']];
  const tags = named.map((value) => (value ?? '').split('.')[0]?.replace('_', '-') ?? '').filter((tag) => tag.length > 0 && tag !== 'C' && tag !== 'POSIX');
  return tags.length > 0 ? [...new Set(tags)] : [Intl.DateTimeFormat().resolvedOptions().locale];
}

/**
 * Where a downloaded project goes by default: the person's documents folder. On Linux its name follows their
 * language and they may have moved it; `user-dirs.dirs` says where it is (the XDG user directories). Elsewhere,
 * and without that file, it is `Documents` in the home folder.
 */
function documentsFolder(): string {
  const home = os.homedir();
  const fallback = path.join(home, 'Documents');
  if (process.platform !== 'linux') {
    return fallback;
  }
  const config = process.env['XDG_CONFIG_HOME'];
  const file = path.join(config !== undefined && path.isAbsolute(config) ? config : path.join(home, '.config'), 'user-dirs.dirs');
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  // One line of the file: XDG_DOCUMENTS_DIR="$HOME/Dokumente". The value is absolute or starts at $HOME.
  const named = /^XDG_DOCUMENTS_DIR="(.*)"\s*$/m.exec(text)?.[1];
  if (named === undefined) {
    return fallback;
  }
  const folder = named.startsWith('$HOME/') ? path.join(home, named.slice('$HOME/'.length)) : named;
  return path.isAbsolute(folder) ? folder : fallback;
}

/** Hands a folder or an address to the system's opener. Nothing is waited for: the opener is the person's own program. */
function openWithSystem(target: string): void {
  const [command, args] =
    process.platform === 'darwin'
      ? (['open', [target]] as const)
      : process.platform === 'win32'
        ? (['explorer.exe', [target]] as const)
        : (['xdg-open', [target]] as const);
  const child = spawn(command, [...args], { stdio: 'ignore', detached: true });
  // A computer with no desktop has no opener: said in the log, since nothing on a screen can say it.
  child.on('error', (error) => console.warn(`[server] could not open ${target}:`, error.message));
  child.unref();
}
