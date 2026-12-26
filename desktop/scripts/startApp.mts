#!/usr/bin/env node
// Starts the desktop app from this checkout: the real window (Neutralino) on the real server (dist/electron/serve.js),
// started the way a click on the icon starts them, by the launcher.
//
//   node desktop/scripts/startApp.mts [folder-or-webstudio-link] [--data-folder=<folder>] [--follow]
//
//   bun run app:start     builds first, then this
//   bun run app:dev       this with `--follow`, on what is already built: the server's log in the terminal until
//                         Webstudio closes, and Ctrl-C closes it
//
// Nothing is copied: the app folder it makes (node_modules/.cache/webstudio-app) only names the files of this checkout,
// so a rebuild is what the next start runs. A Webstudio that already runs on the same data folder takes the folder or
// link instead, as it does for a second click. The packaged app is `bun run app:package`.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import { APP_MANIFEST_FILE, defaultDataFolder } from '../bridge/appFolder.ts';
import { lockFileIn, parseInstanceRecord } from '../bridge/instanceRecord.ts';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';
import { isRunning } from '../bridge/processes.ts';
import { isRecord } from '../bridge/shellResult.ts';
import { fetchNeutralino } from './fetchNeutralino.mts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const APP_FOLDER = path.join(ROOT, 'node_modules', '.cache', 'webstudio-app');
const SERVER_ENTRY = path.join(ROOT, 'dist', 'electron', 'serve.js');
const LAUNCHER_ENTRY = path.join(ROOT, 'desktop', 'launcher', 'launcher.mts');
/** The same size the packaged app's icon has (packageApp.mts). */
const ICON_PX = 256;
const FOLLOW_POLL_MS = 100;

/** Writes the app folder that names this checkout's files, and returns it. */
async function makeAppFolder(): Promise<string> {
  for (const built of [SERVER_ENTRY, path.join(ROOT, 'dist', 'renderer', 'index.html')]) {
    if (!fs.existsSync(built)) {
      throw new Error(`${path.relative(ROOT, built)} is missing: run \`bun run build\` first, or use \`bun run app:start\``);
    }
  }
  const shellFolder = path.join(APP_FOLDER, 'shell');
  fs.mkdirSync(shellFolder, { recursive: true });
  // Under the name `webstudio`: the program's name is the window's class and the webview's data folder (packageApp.mts).
  const shell = path.join(shellFolder, OPERATING_SYSTEM === 'windows' ? 'webstudio.exe' : 'webstudio');
  const neutralino = await fetchNeutralino(`${process.platform}-${process.arch}`);
  if (!fs.existsSync(shell) || fs.statSync(shell).size !== fs.statSync(neutralino).size) {
    fs.copyFileSync(neutralino, shell);
    fs.chmodSync(shell, 0o755);
  }
  const icon = path.join(shellFolder, 'icon.png');
  if (!fs.existsSync(icon)) {
    await sharp(path.join(ROOT, 'resources', 'icon.png'))
      .resize(ICON_PX, ICON_PX)
      .png({ palette: true })
      .toFile(icon);
  }
  const manifest = {
    version: repositoryVersion(),
    platform: `${process.platform}-${process.arch}`,
    // Whole paths, not `./` entries: every part stays where the checkout has it (desktop/bridge/appFolder.ts).
    server: [process.execPath, SERVER_ENTRY, '--shell'],
    launcher: [process.execPath, LAUNCHER_ENTRY],
    shell,
    shellConfig: path.join(ROOT, 'desktop', 'neutralino.config.json'),
    icon,
    parts: [],
  };
  fs.writeFileSync(path.join(APP_FOLDER, APP_MANIFEST_FILE), `${JSON.stringify(manifest, undefined, 2)}\n`);
  return APP_FOLDER;
}

function repositoryVersion(): string {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  if (!isRecord(manifest) || typeof manifest['version'] !== 'string') {
    throw new Error('package.json has no version');
  }
  return manifest['version'];
}

/**
 * Prints the server's log as it grows, until the server of this data folder has ended. Ctrl-C asks the server to stop,
 * which closes the window; the loop then ends by itself, so nothing is left running behind a closed terminal.
 */
async function follow(dataFolder: string): Promise<void> {
  const logFile = path.join(dataFolder, 'logs', 'server.log');
  const record = fs.existsSync(lockFileIn(dataFolder)) ? parseInstanceRecord(fs.readFileSync(lockFileIn(dataFolder), 'utf8')) : undefined;
  if (record?.state !== 'running') {
    return;
  }
  const { server } = record;
  process.on('SIGINT', () => {
    if (isRunning(server)) {
      process.kill(server.pid, 'SIGTERM');
    }
  });
  let offset = 0;
  const printNew = (): void => {
    if (!fs.existsSync(logFile)) {
      return;
    }
    const size = fs.statSync(logFile).size;
    if (size > offset) {
      const file = fs.openSync(logFile, 'r');
      const chunk = Buffer.alloc(size - offset);
      fs.readSync(file, chunk, 0, chunk.length, offset);
      fs.closeSync(file);
      offset = size;
      // The ready line holds a link that signs in once; the window has used it by now, and it is still not printed.
      process.stdout.write(
        chunk
          .toString('utf8')
          .split('\n')
          .filter((line) => !line.includes('"webstudio-ready"'))
          .join('\n'),
      );
    }
  };
  // Ends when the server does: a person closes the window, or Ctrl-C above.
  while (isRunning(server)) {
    printNew();
    await new Promise((resolve) => setTimeout(resolve, FOLLOW_POLL_MS));
  }
  printNew();
}

const args = process.argv.slice(2);
const dataFolder = path.resolve(
  args.find((entry) => entry.startsWith('--data-folder='))?.slice('--data-folder='.length) ?? defaultDataFolder(process.env, OPERATING_SYSTEM),
);
const appFolder = await makeAppFolder();
const passedOn = args.filter((entry) => entry !== '--follow' && !entry.startsWith('--data-folder='));
const launched = spawnSync(process.execPath, [LAUNCHER_ENTRY, `--app-folder=${appFolder}`, `--data-folder=${dataFolder}`, ...passedOn], { stdio: 'inherit' });
if (launched.status !== 0) {
  process.exitCode = launched.status ?? 1;
} else if (args.includes('--follow')) {
  await follow(dataFolder);
}
