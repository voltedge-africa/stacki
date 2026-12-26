// Plain Node as the services see it: the PlatformHost (host/platformHost.ts) of the headless server
// (electron/serve.ts), built from the replacements for Electron's own facilities in host/node/
// (docs/plans/thin-client-natives.md) and, where there is none yet, from the simplest honest answer.
//
// What is done here: the data folders (the ones Electron used, so nothing is migrated), sealed secrets, the bin, helper
// processes, small previews of pictures, a project's picture and an audit's measurements (in a browser already on the
// computer).
//
// What needs the person goes to them. A picker, a notice and the clipboard belong to the window they are looking at: with
// the desktop shell attached (host/desktopShell.ts) its native dialogs are used for a page in its window, and any other
// page is asked itself (host/pageAsks.ts): the in-app folder browser, a dialog, the browser's own clipboard.
//
// What stays the browser's: the editing commands and the microphone, which the page has itself. The product does not
// update itself from here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostAnswer, HostCommand } from '../../shared/ipc/hostAsks';
import { assert } from '../../shared/core/assert';
import { definedFields } from '../../shared/core/boundary';
import { err, ok } from '../../shared/core/result';
import type { DesktopShell } from './desktopShell';
import type { PageAsks } from './pageAsks';
import type { OpenDialogOptions, OpenDialogResult, PlatformHost, PlatformPage, PlatformUpdates, SecretSealer } from './platformHost';
import { runCommand, type RunCommand } from './node/command';
import { createHeadlessCapture } from './node/headlessCapture';
import { appFolders, appVersion } from './node/hostPaths';
import { readImage } from './node/imageOps';
import { openSecretSealer } from './node/secretSeal';
import { openWithSystem, showInFolder } from './node/systemOpener';
import { createTrash } from './node/trash';
import { nodeUtility } from './node/utilityFork';
import { hostWords } from './hostWords';

export interface NodeHostOptions {
  /** The app's data folder; the one Electron used unless a caller keeps its own (a suite, a second copy). */
  readonly userData: string | undefined;
  /** Where the secret key is kept: the system's keyring where it has one, or always a file only this person can read. */
  readonly secretKey: 'keyring' | 'file';
  /** The folder the sources are run from: the repository in development. */
  readonly appPath: string;
  /** The pages connected to the server, which is what a window is here (electron/http/pageChannels.ts). */
  readonly page: PlatformPage;
  /** The questions a page answers for the services (host/pageAsks.ts), and what the page being answered now runs in. */
  readonly asks: PageAsks;
  readonly askedClient: () => 'tab' | 'shell' | undefined;
  /** Where the files a page sends are kept (electron/http/editorServer.ts). */
  readonly uploadsRoot: string;
  /** The desktop shell's window, once there is one; it says itself whether it is attached. Asked at each use. */
  readonly shell?: () => DesktopShell | undefined;
  /** Stops the server in order, with everything it started. */
  readonly quit: () => void;
  /** The product's updates as this server knows them. */
  readonly updates: PlatformUpdates;
  /** Opens a new page of this server in the person's browser, with a link of its own. */
  readonly openInBrowser: () => void;
}

/** Stops being awaited only once the secret key is found or made: a store must never be asked before that. */
export async function nodePlatformHost(options: NodeHostOptions): Promise<PlatformHost> {
  const userData = options.userData ?? appFolders().userData;
  const secrets = await sealer(userData, options.secretKey);
  const trash = createTrash();
  const capture = createHeadlessCapture();
  const attached = (): DesktopShell | undefined => {
    const shell = options.shell?.();
    return shell?.isAttached() === true ? shell : undefined;
  };
  /** Only for the shell's own page: a browser's copy belongs on the clipboard of the browser it was asked in. */
  const copyInShell = async (text: string): Promise<boolean> => {
    const shell = options.askedClient() === 'shell' ? attached() : undefined;
    return shell !== undefined && (await shell.writeClipboardText(text)).ok;
  };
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
      showItemInFolder: (target) => {
        const shown = attached()?.showInFileManager(target) ?? showInFolder(target);
        void Promise.resolve(shown).catch((error: unknown) => console.warn('[server] the file manager could not be asked:', error));
      },
      openExternal: async (url) => {
        // A person in a browser's tab gets the page in that browser, not in whichever one this computer opens links with.
        if (options.askedClient() === 'tab' && (await options.asks.open(url)).kind === 'opened') {
          return;
        }
        const opened = await attached()?.openExternal(url);
        if (opened?.ok !== true) {
          openWithSystem(url);
        }
      },
      // The Dock's and the taskbar's recent lists belong to a desktop app's icon; a server has none.
      noteRecentProject: () => undefined,
      freshPage: async ({ url }) => {
        const answer = await attached()?.freshPage(url);
        // No window is as unable as a shell without the method: the caller keeps the page it has either way.
        if (answer === undefined || (!answer.ok && answer.error.kind === 'unsupported')) {
          return err({ kind: 'unsupported' });
        }
        return answer.ok ? ok(undefined) : err({ kind: 'failed', message: `the window did not start its page again (${answer.error.kind})` });
      },
    },
    clipboard: {
      writeText: async (text) => {
        if (await copyInShell(text)) {
          return;
        }
        const answer = await options.asks.copy(text);
        if (answer.kind !== 'copied') {
          throw new Error(answer.kind === 'failed' ? answer.message : 'The page that asked for the copy has gone.'); // i18n-ignore: an error's own text, shown as every channel failure's is.
        }
      },
    },
    dialogs: {
      showOpenDialog: async (asked) => {
        const shell = attached();
        const native = shell === undefined || options.askedClient() !== 'shell' ? undefined : await pickInShell(shell, asked);
        return native ?? pathsOf(await options.asks.pick(pickQuestion(asked)));
      },
      showMessageBox: async (asked) => {
        const notice = definedFields({
          tone: asked.type === 'warning' || asked.type === 'error' ? asked.type : ('info' as const),
          title: asked.title ?? '',
          message: asked.message,
          detail: asked.detail,
          buttons: asked.buttons ?? [],
          checkbox: asked.checkboxLabel === undefined ? undefined : { label: asked.checkboxLabel, checked: asked.checkboxChecked ?? false },
        });
        const answer = await options.asks.notice(notice);
        if (answer.kind !== 'notice') {
          throw new Error('The notice was closed without an answer.'); // i18n-ignore: logged by the one caller, which then goes on without the notice.
        }
        return { response: answer.button, checkboxChecked: answer.checked };
      },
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
      shrinkImage: async (bytes, { width, quality }) => {
        const image = await readImage(bytes);
        if (!image.ok) {
          return undefined;
        }
        return (image.value.getSize().width > width ? image.value.resize({ width }) : image.value).toJPEG(quality);
      },
    },
    page: options.page,
    lifecycle: { onWillQuit: (listener) => quitListeners.push(listener) },
    // Only macOS keeps a microphone permission per application, and there it is the browser's to ask for.
    microphone: () => ({
      platform: process.platform,
      appName: 'Webstudio',
      mediaAccessStatus: () => 'unknown',
      askForAccess: async () => false,
      openExternal: async (url) => openWithSystem(url),
    }),
    updates: options.updates,
    remote: {
      asks: options.asks,
      uploadsRoot: options.uploadsRoot,
      run: async (command) => {
        const shell = attached();
        if (command === 'quit') {
          options.quit();
          return true;
        }
        if (command === 'openInBrowser') {
          options.openInBrowser();
          return true;
        }
        return shell !== undefined && (await runInShell(shell, command));
      },
      copy: copyInShell,
    },
  };
}

/** What a page is asked for `asked`: the same picker, drawn in the page. */
function pickQuestion(asked: OpenDialogOptions): Parameters<PageAsks['pick']>[0] {
  const properties = asked.properties ?? [];
  const files = properties.includes('multiSelections') ? ('files' as const) : ('file' as const);
  return definedFields({
    title: asked.title ?? '',
    buttonLabel: asked.buttonLabel,
    startAt: asked.defaultPath,
    choose: properties.includes('openDirectory') ? ('folder' as const) : files,
    filters: (asked.filters ?? []).map((filter) => ({ name: filter.name, extensions: [...filter.extensions] })),
  });
}

function pathsOf(answer: HostAnswer): OpenDialogResult {
  return answer.kind === 'paths' ? { canceled: false, filePaths: [...answer.paths] } : { canceled: true, filePaths: [] };
}

/** The shell's own dialog; undefined when it could not be shown, so the page is asked instead. */
async function pickInShell(shell: DesktopShell, asked: OpenDialogOptions): Promise<OpenDialogResult | undefined> {
  const { choose, title, startAt, filters } = pickQuestion(asked);
  const place = { title, ...(startAt === undefined ? {} : { startAt }) };
  if (choose === 'folder') {
    const folder = await shell.pickFolder(place);
    return folder.ok ? { canceled: folder.value === undefined, filePaths: folder.value === undefined ? [] : [folder.value] } : undefined;
  }
  const files = await shell.pickFiles({ ...place, filters, choose: choose === 'files' ? 'many' : 'one' });
  return files.ok ? { canceled: files.value.length === 0, filePaths: [...files.value] } : undefined;
}

async function runInShell(shell: DesktopShell, command: Exclude<HostCommand, 'openInBrowser' | 'quit'>): Promise<boolean> {
  switch (command) {
    case 'minimize':
      return (await shell.window.minimize()).ok;
    case 'maximize': {
      const now = await shell.window.isMaximized();
      return (await (now.ok && now.value ? shell.window.unmaximize() : shell.window.maximize())).ok;
    }
    case 'fullScreen': {
      const now = await shell.window.isFullScreen();
      return (await shell.window.setFullScreen(now.ok && now.value ? 'off' : 'on')).ok;
    }
    case 'closeWindow':
      return shell.window.close().ok;
    default: {
      const exhaustive: never = command;
      assert(false, `nodeHost: every window command is carried out, ${String(exhaustive)} too`);
    }
  }
}

/**
 * The stores' sealer over host/node/secretSeal.ts. `strong` is that module's `keyFile: 'refused'`: the stores that
 * refused Linux's `basic_text` under Electron (deploy links, the Claude key) refuse a key kept by file permissions.
 */
async function sealer(userData: string, secretKey: NodeHostOptions['secretKey']): Promise<SecretSealer> {
  const opened = await openSecretSealer(userData, { platform: process.platform, run: keyringRunner(secretKey) });
  const kept = opened.crypt({ keyFile: 'accepted' });
  const guarded = opened.crypt({ keyFile: 'refused' });
  return { available: kept.available, strong: guarded.available, encrypt: kept.encrypt, decrypt: kept.decrypt };
}

/** How keyring programs are started: a key kept in its file starts none, so a suite never reaches the person's keyring. */
export function keyringRunner(secretKey: NodeHostOptions['secretKey']): RunCommand {
  return secretKey === 'keyring' ? runCommand : noKeyring;
}

/** A computer where no keyring program can be started, so the key is kept in its file: what a suite and a container need. */
const noKeyring: RunCommand = async () => ({ ok: false, error: { kind: 'not-started', code: 'ENOENT' } });

function captureFailure(failure: { readonly kind: string; readonly detail?: string }): string {
  // i18n-ignore: the kind and the browser's own detail are diagnostics; the Audits panel shows a measurement's message as it is.
  return failure.kind === 'no-browser' ? hostWords('error.server.noBrowser') : `${failure.kind}: ${failure.detail ?? ''}`.trim();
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
