// Finding a browser of the Chromium family that is already on this computer (Chrome, Chromium, Edge, Brave), for the
// pictures and measurements of headlessCapture.ts. Nothing is started and nothing is downloaded.
import fs from 'node:fs';
import path from 'node:path';
import { err, ok, type Result } from '../../../shared/core/result';

/** Names the browser to use, by its absolute path. When it is set, nothing else is looked for. */
const BROWSER_VARIABLE = 'WEBSTUDIO_BROWSER';

export interface FoundBrowser {
  readonly program: string;
  /** Where its temporary profile must be made: a sandboxed package sees only a folder of its own. */
  readonly profileParent: string;
}

export interface BrowserHost {
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
  readonly temporaryDirectory: string;
}

/** The browser, or every place it was looked for. */
export function findBrowser(host: BrowserHost): Result<FoundBrowser, { readonly looked: readonly string[] }> {
  const chosen = host.environment[BROWSER_VARIABLE];
  const programs = chosen !== undefined && chosen !== '' ? [chosen] : candidates(host);
  const program = programs.find(isProgram);
  return program === undefined ? err({ looked: programs }) : ok({ program, profileParent: profileParent(program, host) });
}

function isProgram(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return path.isAbsolute(file) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function candidates(host: BrowserHost): readonly string[] {
  if (host.platform === 'darwin') {
    return ['/Applications', path.posix.join(host.homeDirectory, 'Applications')].flatMap((folder) =>
      MAC_APPS.map((app) => path.posix.join(folder, `${app}.app`, 'Contents', 'MacOS', app)),
    );
  }
  if (host.platform === 'win32') {
    const folders = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((name) => host.environment[name] ?? []);
    return WINDOWS_PROGRAMS.flatMap((program) => folders.map((folder) => path.win32.join(folder, program)));
  }
  return linuxCandidates(host);
}

const MAC_APPS = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'];

const WINDOWS_PROGRAMS = [
  'Google\\Chrome\\Application\\chrome.exe',
  'Chromium\\Application\\chrome.exe',
  // Part of Windows, so there is nearly always one.
  'Microsoft\\Edge\\Application\\msedge.exe',
  'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
];

const LINUX_COMMANDS = ['google-chrome-stable', 'google-chrome', 'chromium', 'microsoft-edge-stable', 'microsoft-edge', 'brave-browser', 'brave'];
/** Where the packages put them, for a server started by a desktop that gave it a short PATH. */
const LINUX_FOLDERS = ['/usr/bin', '/usr/local/bin', '/snap/bin'];
const FLATPAK_APPS = [
  'com.google.Chrome',
  'org.chromium.Chromium',
  'com.microsoft.Edge',
  'com.brave.Browser',
  'io.github.ungoogled_software.ungoogled_chromium',
];

function linuxCandidates(host: BrowserHost): readonly string[] {
  const onPath = (host.environment['PATH'] ?? '').split(':').filter((folder) => path.posix.isAbsolute(folder));
  const folders = [...new Set([...onPath, ...LINUX_FOLDERS])];
  const flatpaks = ['/var/lib/flatpak', path.posix.join(host.homeDirectory, '.local/share/flatpak')];
  return [
    ...LINUX_COMMANDS.flatMap((command) => folders.map((folder) => path.posix.join(folder, command))),
    // On Ubuntu this is a script that starts the snap, or that says to install it: only when nothing better is there.
    '/usr/bin/chromium-browser',
    // Last: a Flatpak takes about a second longer to start.
    ...FLATPAK_APPS.flatMap((app) => flatpaks.map((folder) => path.posix.join(folder, 'exports/bin', app))),
  ];
}

function profileParent(program: string, host: BrowserHost): string {
  if (/\/flatpak\/exports\/bin\/[^/]+$/.test(program)) {
    return path.posix.join(host.homeDirectory, '.var/app', path.posix.basename(program), 'cache');
  }
  if (program.startsWith('/snap/bin/') || program === '/usr/bin/chromium-browser') {
    const snap = program.startsWith('/snap/bin/') ? path.posix.basename(program) : 'chromium';
    const folder = path.posix.join(host.homeDirectory, 'snap', snap, 'common');
    // `chromium-browser` is an ordinary program where there is no snap.
    return program.startsWith('/snap/') || fs.existsSync(folder) ? folder : host.temporaryDirectory;
  }
  return host.temporaryDirectory;
}
