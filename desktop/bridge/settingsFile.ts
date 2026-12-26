// Webstudio's settings file: `webstudio.toml` in the user data folder (`~/.config/Webstudio` on Linux), which a person edits.
//
// It says where the server with no window listens and by what name other computers open it, which project a server
// opens when a launch names none, and which server the desktop app shows when that is not one it starts itself. Every
// setting has a default, so no file at all is a valid one; `webstudio settings` writes the file with every setting listed.
//
// The server reads it once when it starts and the launcher once per launch. What the command line says wins over it.

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { failure, isRecord, success } from './shellResult.ts';

const SETTINGS_FILE = 'webstudio.toml';

/** The port the interface is served on unless another program has it: unassigned by IANA, and no development tool's default. */
const DEFAULT_PORT = 47_610;
const LOOPBACK_ADDRESS = '127.0.0.1';
const PORT_MAX = 65_535;

export interface WebstudioSettings {
  /** The address the server with no window listens on: `127.0.0.1` for this computer only, `0.0.0.0` for every address it has. */
  readonly host: string;
  readonly port: number;
  /**
   * The name or address other computers open the server by. Undefined with a loopback `host`: nobody else opens it.
   * Undefined with another `host`: this computer's own name.
   */
  readonly name: string | undefined;
  /** Whether what stands in front of the server (`tailscale serve`) serves it over HTTPS, under the same port numbers. */
  readonly https: boolean;
  /** The project a server opens when the launch names none. */
  readonly project: string | undefined;
  /** The desktop app's server when it is not one the app starts itself: `http://<name>:<port>`. */
  readonly server: string | undefined;
  /** What the desktop app proves itself to `server` with: that server's `webstudio connect` prints it. */
  readonly key: string | undefined;
}

export const DEFAULT_SETTINGS: WebstudioSettings = {
  host: LOOPBACK_ADDRESS,
  port: DEFAULT_PORT,
  name: undefined,
  https: false,
  project: undefined,
  server: undefined,
  key: undefined,
};

export type SettingsResult = { readonly ok: true; readonly value: WebstudioSettings } | { readonly ok: false; readonly error: string };

export function settingsFileIn(dataFolder: string): string {
  return path.join(dataFolder, SETTINGS_FILE);
}

/** Whether the server is for this computer only. */
export function isLoopbackHost(host: string): boolean {
  return host === LOOPBACK_ADDRESS || host === 'localhost' || host === '::1';
}

/** The settings in the data folder; the defaults when there is no file. A file that cannot be read as settings is an error with its reason. */
export function readSettings(dataFolder: string, homeFolder: string): SettingsResult {
  const file = settingsFileIn(dataFolder);
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return success(DEFAULT_SETTINGS);
  }
  const parsed = parseSettings(text, homeFolder);
  return parsed.ok ? parsed : failure(`${file}: ${parsed.error}`);
}

export function parseSettings(text: string, homeFolder: string): SettingsResult {
  let input: unknown = undefined;
  try {
    input = parse(text);
  } catch (error: unknown) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  if (!isRecord(input)) {
    return failure('it is not a table of settings');
  }
  const host = textOf(input, 'host');
  const name = textOf(input, 'name');
  const project = textOf(input, 'project');
  const server = textOf(input, 'server');
  const key = textOf(input, 'key');
  for (const read of [host, name, project, server, key]) {
    if (!read.ok) {
      return read;
    }
  }
  const port = input['port'] ?? DEFAULT_PORT;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > PORT_MAX) {
    return failure(`port is a whole number from 1 to ${String(PORT_MAX)}`);
  }
  const https = input['https'] ?? false;
  if (typeof https !== 'boolean') {
    return failure('https is true or false');
  }
  const serverAddress = valueOf(server);
  if (serverAddress !== undefined && serverOrigin(serverAddress) === undefined) {
    return failure('server is an address like "https://workstation.example.ts.net:47610"');
  }
  const projectFolder = valueOf(project);
  return success({
    host: valueOf(host) ?? LOOPBACK_ADDRESS,
    port,
    name: valueOf(name),
    https,
    project: projectFolder === undefined ? undefined : path.resolve(homeFolder, projectFolder.replace(/^~(?=$|\/)/, homeFolder)),
    server: serverAddress === undefined ? undefined : serverOrigin(serverAddress),
    key: valueOf(key),
  });
}

/** The origin of a server's address, or undefined when it is not an http or https address. */
function serverOrigin(address: string): string | undefined {
  const url = URL.parse(address);
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' ? url.origin : undefined;
}

type TextResult = { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly error: string };

/** A setting that is text: absent and empty both mean "not set". */
function textOf(input: Readonly<Record<string, unknown>>, name: string): TextResult {
  const value = input[name];
  if (value === undefined || value === '') {
    return success(undefined);
  }
  return typeof value === 'string' ? success(value) : failure(`${name} is text in quotes`);
}

function valueOf(read: TextResult): string | undefined {
  return read.ok ? read.value : undefined;
}

/** Writes the file with every setting listed, unless there is one. Readable by its owner only: it may come to hold a key. */
export function writeFirstSettings(dataFolder: string): 'written' | 'there' {
  const file = settingsFileIn(dataFolder);
  if (fs.existsSync(file)) {
    return 'there';
  }
  fs.mkdirSync(dataFolder, { recursive: true });
  fs.writeFileSync(file, FIRST_SETTINGS, { mode: 0o600 });
  return 'written';
}

const CLIENT_KEY_FILE = 'client.key';
const CLIENT_KEY_BYTES = 32;

/** The key another computer's desktop app proves itself with, or undefined when this computer's server never made one. */
export function readClientKey(dataFolder: string): string | undefined {
  try {
    const key = fs.readFileSync(path.join(dataFolder, CLIENT_KEY_FILE), 'utf8').trim();
    return key === '' ? undefined : key;
  } catch {
    return undefined;
  }
}

/** The key, made once and kept: a desktop app that was given it stays connected from launch to launch. Its owner alone reads it. */
export function ensureClientKey(dataFolder: string): string {
  const kept = readClientKey(dataFolder);
  if (kept !== undefined) {
    return kept;
  }
  const key = randomBytes(CLIENT_KEY_BYTES).toString('hex');
  fs.mkdirSync(dataFolder, { recursive: true });
  fs.writeFileSync(path.join(dataFolder, CLIENT_KEY_FILE), `${key}\n`, { mode: 0o600 });
  return key;
}

const FIRST_SETTINGS = `# Webstudio's settings. Every setting is listed here. One that is commented out is at the default shown.
# After a change, start Webstudio again: systemctl --user restart webstudio, or close the desktop app and open it.

# The address the server with no window listens on. 127.0.0.1 is this computer only; 0.0.0.0 lets other computers
# reach it. Whoever signs in can read and change your projects and run programs as you: open it only to a network
# you trust, such as your own Tailscale network. The desktop app's own server is always for this computer only.
# host = "127.0.0.1"

# The port it listens on. Keep it an uncommon one. Each open site is previewed on a port after it.
# port = ${String(DEFAULT_PORT)}

# The name or address other computers open this one by. Empty: nobody else opens it when host is 127.0.0.1, and
# this computer's name otherwise.
# name = ""

# A browser gives a page from another computer all it needs only over HTTPS. Webstudio serves plain HTTP: put
# something in front that adds HTTPS under the same port numbers, and say so here. With Tailscale, keep host at
# 127.0.0.1, set name to this computer's Tailscale name, and run once (the second is for the site's preview):
#   tailscale serve --bg --https=${String(DEFAULT_PORT)} http://127.0.0.1:${String(DEFAULT_PORT)}
#   tailscale serve --bg --https=${String(DEFAULT_PORT + 1)} http://127.0.0.1:${String(DEFAULT_PORT + 1)}
# https = false

# The project a server opens when it is started with none. A leading ~ is your home folder. Empty: the start screen.
# project = ""

# The server the desktop app shows. Empty: the app starts its own, on this computer. To use another computer's, run
# 'webstudio connect' there and copy the two lines it prints to here.
# server = ""
# key = ""
`;
