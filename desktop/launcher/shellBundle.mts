// What Neutralino is started with: `resources.neu`, a bundle written for each launch into a folder only its owner can
// read. It holds Neutralino's configuration, with this launch's address and window in it, and the icon.
//
// Why not the command line, which Neutralino also reads: every user of the computer can see it, and the address holds
// the one-time token.
//
// Why a bundle and not a folder of files: with `--res-mode=directory` Neutralino's own web server gives out any file
// the person can read, to anyone on the computer who asks for `/..%2f..%2f…`. From a bundle it can only give out what
// is in the bundle, and `documentRoot` in the configuration points it at a folder that is not there, so it gives out
// nothing. That server cannot be switched off: the native API is served by it.
//
// The format is Electron's asar: two length-prefixed headers, a JSON tree of sizes and offsets, then the files.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WindowState } from '../bridge/windowState.ts';
import { startsHidden, WINDOW_SIZE } from '../bridge/windowState.ts';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';
import { isRecord, parseJson } from '../bridge/shellResult.ts';

const BUNDLE_FILE = 'resources.neu';
const BUNDLE_FOLDER = 'shell-run';
const REMOTE_BUNDLE_FOLDER = 'shell-remote';

/** The variable a developer, or a measurement, starts Webstudio with to inspect its page: a port on this computer. */
export const INSPECT_PORT_VARIABLE = 'WEBSTUDIO_INSPECT_PORT';

/**
 * The port the page's inspector is served on, when the launch was asked for one. Off unless asked: an inspectable
 * page can be driven by any program of this user, and costs the webview memory nobody else should pay.
 */
export function inspectorPort(environment: NodeJS.ProcessEnv): number | undefined {
  const port = Number(environment[INSPECT_PORT_VARIABLE]);
  return Number.isSafeInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

export interface BundleFile {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface ShellStart {
  /** `on`: the page can be inspected, by WebKit's own inspector or over the port the launcher was given (launch.mts). */
  readonly inspector: 'on' | 'off';
  readonly url: string;
  readonly port: number;
  readonly window: WindowState;
  readonly version: string;
  /**
   * `window`: the page is another computer's server (the settings file's `server`). No server here holds the window,
   * so it shows itself, ends its process when it is closed, and is given no native service to call.
   */
  readonly owner?: 'server' | 'window';
}

/** Neutralino's configuration for one launch, on top of the fixed part in `desktop/neutralino.config.json`. */
export function shellConfiguration(template: unknown, start: ShellStart): Readonly<Record<string, unknown>> {
  const modes = isRecord(template) && isRecord(template['modes']) ? template['modes'] : undefined;
  if (!isRecord(template) || modes === undefined || !isRecord(modes['window'])) {
    throw new Error('neutralino.config.json has no modes.window');
  }
  const { bounds } = start.window;
  const alone = start.owner === 'window';
  const hidden = !alone && startsHidden(OPERATING_SYSTEM);
  const window = {
    ...modes['window'],
    width: bounds?.width ?? WINDOW_SIZE.widthPxFirst,
    height: bounds?.height ?? WINDOW_SIZE.heightPxFirst,
    minWidth: WINDOW_SIZE.widthPxMin,
    minHeight: WINDOW_SIZE.heightPxMin,
    // On Linux the session asks for it once the window is there: asked for here, GNOME forgets it (shellSession.ts).
    maximize: start.window.maximized && hidden,
    hidden,
    transparent: !hidden,
    // Never opened by itself: a person opens it from the page's own menu, a tool reaches it over its port.
    enableInspector: start.inspector === 'on',
    openInspectorOnStartup: false,
    ...(bounds === undefined ? { center: true } : { center: false, x: bounds.x, y: bounds.y }),
    ...(alone ? { exitProcessOnClose: true } : {}),
  };
  const configuration = { ...template, version: start.version, port: start.port, url: start.url, modes: { ...modes, window } };
  // A page from another computer is given nothing of this one: no native call, and no extension to wait for.
  return alone ? { ...configuration, enableNativeAPI: false, nativeAllowList: [], enableExtensions: false, extensions: [] } : configuration;
}

/** Writes the bundle for this launch and returns the folder Neutralino is pointed at. */
export function writeShellBundle(dataFolder: string, configFile: string, iconFile: string, start: ShellStart): string {
  const configuration = shellConfiguration(parseJson(fs.readFileSync(configFile, 'utf8')), start);
  // A window on another computer's server has a bundle of its own: this computer's Webstudio may be starting beside it.
  const folder = path.join(dataFolder, start.owner === 'window' ? REMOTE_BUNDLE_FOLDER : BUNDLE_FOLDER);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, BUNDLE_FILE);
  const files = [
    { name: 'neutralino.config.json', bytes: Buffer.from(JSON.stringify(configuration)) },
    { name: 'icon.png', bytes: fs.readFileSync(iconFile) },
  ];
  // Made anew, since `mode` does nothing to a file that exists.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, bundleOf(files), { mode: 0o600 });
  return folder;
}

export function bundleOf(files: readonly BundleFile[]): Buffer {
  const entries: Record<string, { readonly size: number; readonly offset: string }> = {};
  let offset = 0;
  for (const file of files) {
    entries[file.name] = { size: file.bytes.length, offset: String(offset) };
    offset += file.bytes.length;
  }
  // Padded with spaces to a whole number of 32-bit words. Neutralino parses the padding as part of the JSON, so the zero
  // bytes asar itself pads with would be a syntax error.
  const tree = Buffer.from(JSON.stringify({ files: entries }));
  const header = Buffer.concat([tree, Buffer.alloc((4 - (tree.length % 4)) % 4, ' ')]);
  const sizes = Buffer.alloc(16);
  sizes.writeUInt32LE(4, 0);
  sizes.writeUInt32LE(header.length + 8, 4);
  sizes.writeUInt32LE(header.length + 4, 8);
  sizes.writeUInt32LE(header.length, 12);
  return Buffer.concat([sizes, header, ...files.map((file) => file.bytes)]);
}
