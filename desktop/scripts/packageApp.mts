#!/usr/bin/env node
// Makes the runnable app folder for this operating system, and on Linux its archive.
//
//   node desktop/scripts/packageApp.mts [--out=<folder>] [--runtime=<program>|this] [--server=<folder>|built] [--archive]
//
// `--runtime` is the program that runs the server and the launcher (Node's own binary, `node -p process.execPath`), `--server` the server's folder, whose entry
// is `main.js`; `--server=built` makes that folder from this checkout's build (stageServer.mts). A part that is not given is left as a placeholder that says
// what belongs there, so that a later step can drop it in. `app.json` in the result lists every part (desktop/README.md, "The app folder").
//
// The whole app, runnable from anywhere: `bun run app:package` (the build, then `--runtime=this --server=built --archive`).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import sharp from 'sharp';
import { APP_MANIFEST_FILE } from '../bridge/appFolder.ts';
import { publicKeyOf, SIGNING_KEY_VARIABLE } from '../update/signature.ts';
import { isRecord } from '../bridge/shellResult.ts';
import { OWN_SHELL_MANIFEST, type OwnShell } from '../launcher/shellChoice.mts';
import { buildShell, highestGlibc } from './buildShell.mts';
import { fetchNeutralino } from './fetchNeutralino.mts';
import { makeLauncherBundle, makeWindowBundle } from './macBundle.mts';
import { stageServer } from './stageServer.mts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
/** Large enough for a task switcher on a dense screen; the 1080-pixel original costs the window megabytes. */
const ICON_PX = 256;
/** What `--server` takes in place of a folder: the server is made from this checkout's build. */
export const BUILT_SERVER = 'built';
/** What `--runtime` takes in place of a program: the Node that runs this script. */
const THIS_RUNTIME = 'this';

export interface PackageOptions {
  readonly outputFolder: string;
  /** Left out, a placeholder. */
  readonly runtime?: string;
  /** A folder to copy, or `built` for this checkout's build output and the packages it loads (stageServer.mts). */
  readonly serverFolder?: string;
  /** Replaces the server's command, for a server that is not the packaged one. */
  readonly serverCommand?: readonly string[];
  readonly version?: string;
}

interface AppPart {
  readonly path: string;
  readonly what: string;
  readonly state: 'present' | 'placeholder';
}

export interface PackagedApp {
  /** What the person gets: the folder, or the bundle on macOS. */
  readonly root: string;
  /** The folder that holds `app.json`. */
  readonly appFolder: string;
}

/** Where a release says its update feed is, at packaging time. */
export const UPDATE_FEED_VARIABLE = 'WEBSTUDIO_UPDATE_FEED_URL';

// The public half of the release's signing key, which updates are checked against, and where the feed is. A build made
// without the key (every build but a release) carries neither, and takes no update.
function updateEntries(environment: NodeJS.ProcessEnv): { readonly updateKey?: string; readonly updateFeed?: string } {
  const privateKey = environment[SIGNING_KEY_VARIABLE];
  if (privateKey === undefined || privateKey === '') {
    return {};
  }
  const feed = environment[UPDATE_FEED_VARIABLE];
  return { updateKey: publicKeyOf(privateKey), ...(feed === undefined || feed === '' ? {} : { updateFeed: feed }) };
}

/** Builds for the platform it runs on: the server's native modules and the runtime are this platform's too. */
export async function packageApp(options: PackageOptions): Promise<PackagedApp> {
  const version = options.version ?? repositoryVersion();
  const windows = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const runtime = windows ? 'runtime/node.exe' : 'runtime/node';
  const launcher = 'launcher/launcher.mjs';
  const root = path.join(options.outputFolder, mac ? 'Webstudio.app' : `webstudio-${version}-${process.platform}-${process.arch}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(options.outputFolder, { recursive: true });
  const icons = path.join(ROOT, 'resources');
  const appFolder = mac ? makeLauncherBundle({ bundle: root, version, runtime, launcher, iconFile: path.join(icons, 'icon.icns') }) : root;
  fs.mkdirSync(path.join(appFolder, 'shell'), { recursive: true });

  const platform = `${process.platform}-${process.arch}`;
  const neutralino = await fetchNeutralino(platform);
  // The program's name is the name the window goes by: its class on Linux, and the webview's data folder.
  const shell = mac ? 'shell/Webstudio.app/Contents/MacOS/webstudio' : windows ? 'shell/webstudio.exe' : 'shell/webstudio';
  if (mac) {
    makeWindowBundle(path.join(appFolder, 'shell', 'Webstudio.app'), neutralino, path.join(icons, 'icon.icns'), version);
  } else {
    fs.copyFileSync(neutralino, path.join(appFolder, shell));
    fs.chmodSync(path.join(appFolder, shell), 0o755);
  }
  if (platform === 'linux-x64') {
    addOwnShell(path.join(appFolder, 'shell'));
  }
  fs.copyFileSync(path.join(ROOT, 'desktop', 'neutralino.config.json'), path.join(appFolder, 'shell', 'neutralino.config.json'));
  await sharp(path.join(icons, 'icon.png'))
    .resize(ICON_PX, ICON_PX)
    .png({ palette: true })
    .toFile(path.join(appFolder, 'shell', 'icon.png'));
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'desktop', 'launcher', 'launcher.mts')],
    outfile: path.join(appFolder, launcher),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
  });

  const parts: readonly AppPart[] = [
    { path: 'shell', what: 'Neutralino, its configuration and the icon', state: 'present' },
    { path: launcher, what: 'the launcher, one file', state: 'present' },
    placeRuntime(path.join(appFolder, runtime), runtime, options.runtime),
    placeServer(path.join(appFolder, 'server'), options.serverFolder),
  ];
  const manifest = {
    version,
    platform,
    ...updateEntries(process.env),
    // Entries that start with `./` are paths in this folder (desktop/bridge/appFolder.ts reads this file).
    server: options.serverCommand ?? [`./${runtime}`, './server/main.js', '--shell'],
    launcher: [`./${runtime}`, `./${launcher}`],
    shell: `./${shell}`,
    shellConfig: './shell/neutralino.config.json',
    icon: './shell/icon.png',
    parts,
  };
  fs.writeFileSync(path.join(appFolder, APP_MANIFEST_FILE), `${JSON.stringify(manifest, undefined, 2)}\n`);
  if (process.platform === 'linux') {
    writeAppImageFiles(appFolder, launcher);
    writeInstallFiles(appFolder);
  }
  return { root, appFolder };
}

// Linux x64 ships our own build of the shell (buildShell.mts) beside the released program, and the launcher takes ours
// where the system can load it (shellChoice.mts). Where ours cannot be built, the package has the released one alone:
// packaging does not fail for want of a toolchain.
function addOwnShell(shellFolder: string): void {
  const built = buildShell();
  if (!built.ok) {
    console.warn(`Packaging the released Neutralino alone, without Webstudio's patches: ${built.reason}`);
    return;
  }
  if (built.warning !== undefined) {
    console.warn(`Webstudio's shell was ${built.warning}`);
  }
  placeOwnShell(shellFolder, built.program);
}

/** Puts our shell in the app folder's `shell/`, with what it needs written beside it for the launcher. */
export function placeOwnShell(shellFolder: string, program: string): void {
  const bytes = fs.readFileSync(program);
  const glibc = highestGlibc(bytes);
  if (glibc === undefined) {
    throw new Error(`${program} names no glibc version`);
  }
  // In a folder of its own, because the program's name is the window's class and the webview's data folder.
  const manifest: OwnShell = { program: 'own/webstudio', glibc, library: 'libwebkit2gtk-4.1.so.0', sha256: createHash('sha256').update(bytes).digest('hex') };
  const target = path.join(shellFolder, manifest.program);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { mode: 0o755 });
  fs.writeFileSync(path.join(shellFolder, OWN_SHELL_MANIFEST), `${JSON.stringify(manifest, undefined, 2)}\n`);
}

function placeRuntime(target: string, name: string, runtime: string | undefined): AppPart {
  const what = 'the program that runs the server and the launcher (Node 22.18 or later)';
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (runtime === undefined) {
    fs.writeFileSync(path.join(path.dirname(target), 'PLACEHOLDER.txt'), `Here goes ${path.basename(name)}: ${what}.\n`);
    return { path: name, what, state: 'placeholder' };
  }
  // A version manager puts a small program of its own under the name `node`, which looks for the real one in the
  // person's home folder. Packaged, it would find none; started with other settings, it may set itself up again.
  const itself = execFileSync(runtime, ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
  if (fs.realpathSync(itself) !== fs.realpathSync(runtime)) {
    throw new Error(`${runtime} only starts another program; pass that one: --runtime=${itself}`);
  }
  const program = fs.readFileSync(runtime);
  fs.writeFileSync(target, process.platform === 'win32' ? asWindowsGuiProgram(program) : program, { mode: 0o755 });
  return { path: name, what, state: 'present' };
}

function placeServer(target: string, serverFolder: string | undefined): AppPart {
  const what = 'the server bundle and the interface it serves; its entry is main.js';
  if (serverFolder === undefined) {
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'PLACEHOLDER.txt'), `Here goes ${what}.\n`);
    return { path: 'server', what, state: 'placeholder' };
  }
  if (serverFolder === BUILT_SERVER) {
    stageServer(target);
  } else {
    fs.cpSync(serverFolder, target, { recursive: true });
  }
  return { path: 'server', what, state: 'present' };
}

/**
 * The same program, marked as one with a window of its own. Windows opens a console for a program that is not, so a
 * shortcut to plain `node.exe` flashes a black box at every launch. The mark is one field of the header (2 is a program
 * with windows, 3 a console one), and changing it is what Microsoft's `editbin /SUBSYSTEM:WINDOWS` does. It breaks the
 * program's signature, so it has to be signed again with ours.
 */
export function asWindowsGuiProgram(program: Buffer): Buffer {
  const header = program.length > 0x40 ? program.readUInt32LE(0x3c) : 0;
  const subsystem = header + 0x5c;
  if (program.toString('latin1', header, header + 4) !== 'PE\0\0' || program.readUInt16LE(subsystem) > 3) {
    throw new Error('the runtime is not a Windows program');
  }
  const changed = Buffer.from(program);
  changed.writeUInt16LE(2, subsystem);
  return changed;
}

/** What makes the folder an `AppDir`: `appimagetool <folder>` turns it into one file. */
function writeAppImageFiles(appFolder: string, launcher: string): void {
  // The AppImage runtime sets APPDIR to where the image is mounted, and `env -S` reads it, so this needs no shell.
  fs.writeFileSync(path.join(appFolder, 'AppRun'), `#!/usr/bin/env -S \${APPDIR}/runtime/node\nimport(\`\${process.env.APPDIR}/${launcher}\`);\n`, {
    mode: 0o755,
  });
  // `appimagetool` reads the name and the icon; the entry that a person's desktop uses is the one `--integrate` writes.
  const entry = ['[Desktop Entry]', 'Type=Application', 'Name=Voltedge Webstudio', 'Exec=AppRun %u', 'Icon=webstudio', 'Categories=Development;'];
  entry.push('MimeType=x-scheme-handler/webstudio;inode/directory;', 'StartupWMClass=webstudio');
  fs.writeFileSync(path.join(appFolder, 'webstudio.desktop'), `${entry.join('\n')}\n`);
  fs.copyFileSync(path.join(appFolder, 'shell', 'icon.png'), path.join(appFolder, 'webstudio.png'));
}

/**
 * What a person who was given the folder installs it with: `./install.sh` puts the app, the `webstudio` command, the
 * menu entry and the systemd user service in place, and `./uninstall.sh` takes them away (deploy/).
 */
function writeInstallFiles(appFolder: string): void {
  for (const [name, mode] of [
    ['install.sh', 0o755],
    ['uninstall.sh', 0o755],
    ['webstudio.service', 0o644],
  ] as const) {
    fs.copyFileSync(path.join(ROOT, 'deploy', name), path.join(appFolder, name));
    fs.chmodSync(path.join(appFolder, name), mode);
  }
}

/** The archive the updater downloads: one folder at its top, which is the whole app. */
export function archiveApp(app: PackagedApp): string {
  const archive = `${app.root}.tar.gz`;
  execFileSync('tar', ['-czf', archive, '-C', path.dirname(app.root), path.basename(app.root)]);
  return archive;
}

function repositoryVersion(): string {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  if (!isRecord(manifest) || typeof manifest['version'] !== 'string') {
    throw new Error('package.json has no version');
  }
  return manifest['version'];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const value = (flag: string): string | undefined => process.argv.find((entry) => entry.startsWith(`--${flag}=`))?.slice(flag.length + 3);
  // `this`: the program running this script, which is Node's own binary and not a version manager's stand-in for it.
  const runtime = value('runtime') === THIS_RUNTIME ? process.execPath : value('runtime');
  const serverFolder = value('server');
  const app = await packageApp({
    outputFolder: path.resolve(value('out') ?? path.join(ROOT, 'release', 'desktop')),
    ...(runtime === undefined ? {} : { runtime }),
    ...(serverFolder === undefined ? {} : { serverFolder: serverFolder === BUILT_SERVER ? BUILT_SERVER : path.resolve(serverFolder) }),
  });
  console.log(app.root);
  if (process.argv.includes('--archive')) {
    console.log(archiveApp(app));
  }
}
