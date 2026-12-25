// Gathers what the choice of a site's Node turns on (projectNodeChoice.ts), and makes the environment that goes with it.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { installedNativeBuild } from './nativeBuild';
import { toRecord } from '../../shared/core/record';
import { pathEnvironmentValue, setPathEnvironment } from './platform';
import { chooseProjectNode, type NodeBinary, type ProjectNodeChoice, type ProjectNodeFacts } from './projectNodeChoice';

/** A version manager's shim answers in a moment; one that does not is asking something of the network. */
const VERSION_ASK_MS_MAX = 10_000;
const PIN_FILES = ['.nvmrc', '.node-version'] as const;

interface AskedNode extends NodeBinary {
  /** The binary that ran, past any shim: where npm's global folder is derived from. */
  readonly executable: string | undefined;
}

export interface ProjectNode {
  readonly choice: ProjectNodeChoice;
  /** `environment` for a program of the site's: the chosen Node's folder first, so a nested `node` is the same one. */
  readonly environment: (environment: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

// One answer for each project and computer's Node, until a file that pins the version changes.
const asked = new Map<string, { readonly pins: string; readonly node: AskedNode }>();
const said = new Map<string, string>();

/** The Node for the programs of the project in `directory`; `found` is the computer's (nodeTools' `resolveNodeBin`). */
export function projectNode(directory: string, found: string | undefined): ProjectNode {
  const manifest = readManifest(directory);
  const pins = readPins(directory, manifest);
  const computer = found === undefined ? undefined : askNode(found, directory, JSON.stringify(pins));
  const bundled = bundledNode();
  const installed = installedFolders(directory);
  const facts: ProjectNodeFacts = {
    bundled,
    found: computer,
    pins,
    ranges: readRanges(manifest, installed),
    // Looked for only when it can matter: the same major version loads whatever the computer's compiled.
    nativeBuild: computer?.version?.split('.')[0] === bundled?.version.split('.')[0] ? undefined : installedNativeBuild(installed),
  };
  const choice = chooseProjectNode(facts);
  if (choice.kind !== 'none' && said.get(directory) !== choice.reason) {
    said.set(directory, choice.reason);
    console.log(`Node for ${directory}: ${choice.kind === 'bundled' ? '' : `${choice.bin}, because `}${choice.reason}`);
  }
  return { choice, environment: (environment) => withNodeFirst(environment, choice, computer?.executable) };
}

/** The server's own binary, when it is a plain Node: Electron's runs Node only when told to, and is left alone. */
function bundledNode(): ProjectNodeFacts['bundled'] {
  const { node, electron, bun } = process.versions;
  return electron === undefined && bun === undefined ? { bin: process.execPath, version: node } : undefined;
}

function withNodeFirst(environment: NodeJS.ProcessEnv, choice: ProjectNodeChoice, computerExecutable: string | undefined): NodeJS.ProcessEnv {
  if (choice.kind === 'none') {
    return environment;
  }
  const result = { ...environment };
  const rest = pathEnvironmentValue(result);
  setPathEnvironment(result, [path.dirname(choice.bin), ...(rest === '' ? [] : [rest])].join(path.delimiter));
  // The global folder of npm is taken from the binary that runs it: for the app's Node, the app's own folder. npm is
  // told the computer's instead, so `npm -g` and `npx` find and put things where they did.
  if (choice.kind === 'bundled' && computerExecutable !== undefined && computerExecutable !== choice.bin && result['PREFIX'] === undefined) {
    const folder = path.dirname(computerExecutable);
    result['PREFIX'] = process.platform === 'win32' ? folder : path.dirname(folder);
  }
  return result;
}

function askNode(bin: string, directory: string, pins: string): AskedNode {
  const key = JSON.stringify([bin, directory]);
  const before = asked.get(key);
  if (before !== undefined && before.pins === pins) {
    return before.node;
  }
  let node: AskedNode = { bin, version: undefined, executable: undefined };
  try {
    // Asked from the project's folder: a version manager's shim picks by folder.
    const answer = execFileSync(bin, ['-p', 'JSON.stringify([process.versions.node, process.execPath])'], {
      cwd: directory,
      encoding: 'utf8',
      timeout: VERSION_ASK_MS_MAX,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed: unknown = JSON.parse(answer);
    if (Array.isArray(parsed)) {
      const parts: readonly unknown[] = parsed;
      node = { bin, version: textOf(parts[0]), executable: textOf(parts[1]) };
    }
  } catch {
    // It would not run or would not say: the choice keeps it, as it was used before there was a choice.
  }
  asked.set(key, { pins, node });
  return node;
}

/** The nearest version file up from the project, as version managers read them, and the manifest's own pins. */
function readPins(directory: string, manifest: Readonly<Record<string, unknown>>): ProjectNodeFacts['pins'] {
  const pins: { source: string; version: string }[] = [];
  for (const folder of foldersUpFrom(directory)) {
    for (const file of PIN_FILES) {
      const line = readText(path.join(folder, file))
        ?.split('\n')
        .map((each) => each.trim())
        .find((each) => each !== '' && !each.startsWith('#'));
      if (line !== undefined) {
        pins.push({ source: file, version: line });
      }
    }
    if (pins.length > 0) {
      break;
    }
  }
  pins.push(...otherPins(directory));
  const volta = textOf(toRecord(manifest['volta'])?.['node']);
  if (volta !== undefined) {
    pins.push({ source: 'volta.node', version: volta });
  }
  const installed = textOf(readManifest(path.join(directory, 'node_modules', 'node'))['version']);
  if (installed !== undefined) {
    pins.push({ source: 'the installed `node` package', version: installed });
  }
  return pins;
}

/** asdf's and mise's own files, nearest first. */
function otherPins(directory: string): ProjectNodeFacts['pins'] {
  const forms = [
    { file: '.tool-versions', line: /^\s*(?:nodejs|node)\s+(\S+)/m },
    { file: 'mise.toml', line: /^\s*(?:nodejs|node)\s*=\s*\[?\s*["']([^"']+)/m },
    { file: '.mise.toml', line: /^\s*(?:nodejs|node)\s*=\s*\[?\s*["']([^"']+)/m },
  ] as const;
  return forms.flatMap(({ file, line }) => {
    for (const folder of foldersUpFrom(directory)) {
      const version = line.exec(readText(path.join(folder, file)) ?? '')?.[1];
      if (version !== undefined) {
        return [{ source: file, version }];
      }
    }
    return [];
  });
}

/** Where the project's dependencies are: its own `node_modules`, and those above it up to the one holding Astro. */
function installedFolders(directory: string): readonly string[] {
  const folders: string[] = [];
  for (const folder of foldersUpFrom(directory)) {
    const modules = path.join(folder, 'node_modules');
    folders.push(modules);
    if (fs.existsSync(path.join(modules, 'astro', 'package.json'))) {
      return folders;
    }
  }
  return folders.slice(0, 1);
}

function readRanges(manifest: Readonly<Record<string, unknown>>, installed: readonly string[]): ProjectNodeFacts['ranges'] {
  const runtime = toRecord(toRecord(manifest['devEngines'])?.['runtime']);
  const astro = installed.map((modules) => readManifest(path.join(modules, 'astro'))).find((each) => each['engines'] !== undefined);
  const named = [
    { source: 'engines.node', range: textOf(toRecord(manifest['engines'])?.['node']) },
    { source: 'devEngines.runtime', range: runtime?.['name'] === 'node' ? textOf(runtime['version']) : undefined },
    { source: "the installed Astro's engines.node", range: textOf(toRecord(astro?.['engines'])?.['node']) },
  ];
  return named.flatMap(({ source, range }) => (range === undefined ? [] : [{ source, range }]));
}

/** The folder and each folder above it: as many as the path has parts. */
function foldersUpFrom(directory: string): readonly string[] {
  const parts = path.resolve(directory).split(path.sep);
  return parts.map((_part, index) => parts.slice(0, parts.length - index).join(path.sep) || path.sep);
}

function readManifest(directory: string): Readonly<Record<string, unknown>> {
  const text = readText(path.join(directory, 'package.json'));
  if (text === undefined) {
    return {};
  }
  try {
    return toRecord(JSON.parse(text)) ?? {};
  } catch {
    return {};
  }
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
