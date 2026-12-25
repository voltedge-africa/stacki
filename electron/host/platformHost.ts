// PlatformHost: everything the editor's services need from the program that runs them, said without Electron
// (docs/plans/thin-client.md, step 2). The services (electron/core/appServices.ts) take one and never import
// `electron`; whoever starts them builds it:
//
//   electron/host/electronHost.ts   Electron's `app`, `safeStorage`, `shell`, `dialog`, `utilityProcess` and windows.
//   electron/host/nodeHost.ts       plain Node, for the headless server, on the replacements in electron/host/node/.
//
// A member is here because a service needs it, not because Electron has it. Where a platform cannot do something
// (photograph a page, show a native dialog) the member says so in its type: it is optional, or its answer is a
// refusal, and the service that asked reports that as the expected failure it is. Nothing here pretends.
//
// The types are this file's own, shaped so Electron's values fit them as they are.
import { err, type Result } from '../../shared/core/result';
import type { HostCommand } from '../../shared/ipc/hostAsks';
import type { UpdateAction, UpdateState } from '../../shared/ipc/updateState';
import type { PageAsks } from './pageAsks';

export interface PlatformHost {
  /** Whether this is an installed build or the sources being run, and where the sources are. */
  readonly build: PlatformBuild;
  /** The product's version, as the About box and the update check say it. */
  readonly version: () => string;
  readonly paths: PlatformPaths;
  /** The person's languages, most preferred first: what "System default" resolves the interface language from. */
  readonly systemLanguages: () => readonly string[];
  readonly secrets: SecretSealer;
  readonly shell: PlatformShell;
  readonly clipboard: PlatformClipboard;
  readonly dialogs: PlatformDialogs;
  readonly utility: UtilityProcesses;
  readonly capture: PlatformCapture;
  readonly page: PlatformPage;
  readonly lifecycle: PlatformLifecycle;
  /** The microphone as the operating system sees it (electron/app/microphoneAccess.ts). */
  readonly microphone: () => MicrophoneSystem;
  readonly updates: PlatformUpdates;
  /** What a program whose interface runs in a browser does besides. Electron, which is its own window, leaves it out. */
  readonly remote?: PlatformRemote;
}

/**
 * The server's side of a page in a browser: the questions put to it, the folders it may look through to choose one,
 * the files it sent, and the commands of its in-app menu that a page cannot carry out itself.
 */
interface PlatformRemote {
  readonly asks: Pick<PageAsks, 'answer'>;
  /** Where files the page sent are kept: nothing outside it is ever moved or removed as an upload. */
  readonly uploadsRoot: string;
  /** Carries out a window or program command; false when nothing here can (no window is attached). */
  readonly run: (command: HostCommand) => Promise<boolean>;
  /** Puts text on the system's clipboard without the page; false where only the page's browser can. */
  readonly copy: (text: string) => Promise<boolean>;
}

type PlatformBuild = { readonly kind: 'packaged' } | { readonly kind: 'development'; readonly appPath: string };

interface PlatformPaths {
  /** The app's own data folder: settings, recents, thumbnails, sealed secrets. Never inside a project. */
  readonly userData: () => string;
  readonly home: () => string;
  /** The person's documents folder, where a downloaded project goes by default. */
  readonly documents: () => string;
}

/**
 * Sealing a secret for the disk. A store asks `available` before it keeps anything, and `strong` when what it
 * keeps must not be readable by another program of the same person (a deploy link, an API key that bills).
 */
export interface SecretSealer {
  readonly available: () => boolean;
  /** Whether the seal is the operating system's encryption. False where it only obscures (Linux's `basic_text`). */
  readonly strong: () => boolean;
  readonly encrypt: (text: string) => Buffer;
  readonly decrypt: (data: Buffer) => string;
}

export interface PlatformShell {
  /** Moves a file or folder to the bin, where it can be got back from. Rejects when it could not. */
  readonly trashItem: (path: string) => Promise<void>;
  /** Shows a file in the file manager, selected. */
  readonly showItemInFolder: (path: string) => void;
  /** Opens a web page in the person's browser. */
  readonly openExternal: (url: string) => Promise<void>;
  /** Tells the system a project was opened, for its own recent lists (the Dock's menu, the taskbar's jump list). */
  readonly noteRecentProject: (projectPath: string) => void;
  /**
   * Ends the page's web process and loads `url` in a new one, so that what the old process held goes back to the
   * system (the editor's rest, electron/handlers/restHandlers.ts). Left out, or `unsupported`, where the shell cannot.
   */
  readonly freshPage?: (options: { readonly url: string }) => Promise<Result<void, HostFailure>>;
}

export interface HostFailure {
  readonly code: 'unsupported' | 'failed';
  readonly message: string;
}

/** What a host that cannot start a fresh page process answers. */
export function unsupportedFreshPage(): Promise<Result<void, HostFailure>> {
  return Promise.resolve(err({ code: 'unsupported', message: 'This shell cannot replace its page process' }));
}

export interface PlatformClipboard {
  /** Puts text on the system's clipboard; resolves once it is there, so a copy is acknowledged only after it happened. */
  readonly writeText: (text: string) => Promise<void>;
}

/** One kind of file a picker offers: `{ name: 'Images', extensions: ['png', 'jpg'] }`. */
interface FileFilter {
  readonly name: string;
  readonly extensions: string[];
}

type OpenDialogProperty = 'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles' | 'createDirectory' | 'promptToCreate';

export interface OpenDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: FileFilter[];
  properties?: OpenDialogProperty[];
  message?: string;
}

export interface OpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: string[];
}

interface MessageBoxOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning';
  title?: string;
  message: string;
  detail?: string;
  buttons?: string[];
  checkboxLabel?: string;
  checkboxChecked?: boolean;
}

interface MessageBoxResult {
  readonly response: number;
  readonly checkboxChecked: boolean;
}

interface PlatformDialogs {
  /** The system's file or folder picker. A platform with none answers `canceled`, as a person who closed it would. */
  readonly showOpenDialog: (options: OpenDialogOptions) => Promise<OpenDialogResult>;
  /** A notice the person answers. Rejects where there is nowhere to show one. */
  readonly showMessageBox: (options: MessageBoxOptions) => Promise<MessageBoxResult>;
}

/** How a helper process is started: Electron's `utilityProcess.fork` options, the part the services use. */
export interface UtilityForkOptions {
  /** The name the process is listed under. */
  serviceName?: string;
  /** Flags for the child's JavaScript engine, as `--js-flags=<flags>`. */
  execArgv?: string[];
  cwd?: string;
  stdio?: 'ignore' | 'inherit' | 'pipe';
}

/** What the services use of a helper process. */
interface UtilityChild {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  once(event: 'exit', listener: () => void): unknown;
  kill(): boolean;
}

/**
 * Helper processes that can die without taking the services with them: the code editor's intelligence, the font
 * reader, a formatting run. The module they run reads its messages from `process.parentPort`, as an Electron
 * utility process does; a platform without that gives the child the same port over its own channel.
 */
interface UtilityProcesses {
  readonly fork: (module: string, args: string[], options: UtilityForkOptions) => UtilityChild;
}

/** A rectangle of a page, in the window's device-independent pixels. */
export interface CaptureRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A photographed region: what the services use of Electron's NativeImage. */
export interface CapturedImage {
  readonly isEmpty: () => boolean;
  readonly getSize: () => { readonly width: number; readonly height: number };
  readonly resize: (options: { readonly width?: number; readonly height?: number; readonly quality?: 'good' | 'better' | 'best' }) => CapturedImage;
  readonly toPNG: () => Buffer;
  readonly toJPEG: (quality: number) => Buffer;
}

/** A page to photograph: its address, and how wide the picture kept of it is. The page is laid out at a desktop's width whatever that is. */
export interface PhotographRequest {
  readonly url: string;
  readonly imageWidth: number;
}

export type PagePhotograph = { readonly ok: true; readonly png: Buffer } | { readonly ok: false; readonly error: string };

/** A page to measure, and the two scripts that do it (electron/handlers/auditMeasure.ts). */
export interface MeasureRequest {
  readonly url: string;
  /** Run in the page as it starts, to watch what a browser does not keep for later (long tasks). */
  readonly atStart: string;
  /** An expression evaluated once the page has settled; its value is the measurement. */
  readonly report: string;
}

export type PageMeasure = { readonly ok: true; readonly measurement: unknown } | { readonly ok: false; readonly message: string };

/**
 * Pictures and measurements that need a browser engine the platform owns. Each is optional: a platform that
 * cannot do one leaves it out, and the service that wanted it says so (a start-screen card without a picture, an
 * audit without field measurements, a chat image without its small preview).
 */
interface PlatformCapture {
  /** Loads a page in a browser page of its own, off screen, and photographs the top of it (the start screen's picture of a project). */
  readonly photographPage?: (request: PhotographRequest) => Promise<PagePhotograph>;
  /** Loads a page in a hidden browser page with nothing cached, and reports what its own performance observers saw. */
  readonly measurePage?: (request: MeasureRequest) => Promise<PageMeasure>;
  /** Makes the small preview kept beside an attached image: a JPEG at most `width` pixels wide, or undefined when the bytes are not a picture. */
  readonly shrinkImage?: (bytes: Buffer, options: { readonly width: number; readonly quality: number }) => Promise<Buffer | undefined>;
}

/**
 * The page that shows the editor, as the platform holds it: Electron's one window, or every tab connected to a
 * server. The services tell it things; they never reach into it.
 */
export interface PlatformPage {
  /** Whether the editor is in front of the person now: an agent's notification is only worth sending when it is not. */
  readonly isForeground: () => boolean;
  /**
   * Starts the page over. Letting go of a project is done this way, so nothing of it (a half-loaded page, an undo
   * stack) is still held; the page that loads next asks which project it opens.
   */
  readonly reload: () => void;
  /** Whether a page that starts over lands back in the project that was open (a browser's reload, a development reload) or on the start screen. */
  readonly reloadKeepsProject: () => boolean;
  /** Brings the editor to the front, when it is showing. */
  readonly bringForward: () => void;
  /** Makes sure the editor is showing: brings it forward, or opens its window where the platform owns one and it is closed. */
  readonly ensureShown: () => void;
  /** An editing command on the focused field, where the platform's menu took the key before the page saw it. */
  readonly edit: (command: 'copy' | 'paste' | 'undo' | 'redo') => void;
  /** The language or a preference the platform's own menu shows changed: draw it again. */
  readonly refreshChrome: () => void;
  /** The Files editor's unsaved text is settled: go on with the close, or the quit, that waited for it. */
  readonly closeAfterSettle: () => void;
  /** The person chose to stay: the close or quit that waited is off. */
  readonly keepOpen: () => void;
}

interface PlatformLifecycle {
  /** Runs `listener` as the program is about to end, while files can still be written. */
  readonly onWillQuit: (listener: () => void) => void;
}

/** The microphone as the operating system sees it: what electron/app/microphoneAccess.ts asks and reports from. */
export interface MicrophoneSystem {
  readonly platform: NodeJS.Platform;
  /** The application's own name, as the system lists it under Privacy & Security. */
  readonly appName: string;
  readonly mediaAccessStatus: () => string;
  /** Shows the system's prompt; resolves true when the person allowed it. */
  readonly askForAccess: () => Promise<boolean>;
  readonly openExternal: (url: string) => Promise<void>;
}

/** The product's own updates. A platform that does not update itself is always `idle` and ignores every action. */
export interface PlatformUpdates {
  readonly current: () => UpdateState;
  readonly act: (action: UpdateAction) => void;
}
