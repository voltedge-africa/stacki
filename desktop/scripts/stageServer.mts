#!/usr/bin/env node
// Makes the server's folder for the app folder (packageApp.mts, `--server=built`): everything the built server needs
// to run from anywhere, with no repository and no `node_modules` of a checkout beside it.
//
//   node desktop/scripts/stageServer.mts <target-folder>
//
//   <target>/main.js          the entry `app.json` names: it starts dist/electron/serve.js
//   <target>/package.json     the product's name and version (electron/host/node/hostPaths.ts reads it)
//   <target>/dist/            the build output as it is: the services, the contracts, the interface and what a
//                             project's own dev server loads from it by path (electron/lib/runtimePaths.ts)
//   <target>/node_modules/    the packages the services load at run time, and theirs: `dependencies` of package.json
//
// Why a folder of files and not one bundled file: a runtime keeps the source of every script it has loaded, used or
// not. The services load by need (the start screen needs a small part of them), so one file holding all of them would
// cost the start screen the memory of the whole editor. As files, what is not needed is not read: the server's own
// modules are rewritten to load what they import on first use (loadOnFirstUse.mts), since as compiled they load
// everything they could ever need when the entry is loaded.
//
// It copies what is built: run `bun run build` first.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../bridge/shellResult.ts';
import { loadOnFirstUse } from './loadOnFirstUse.mts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

/**
 * The parts of the build output that are the server's own CommonJS modules. The interface (`renderer`) is a browser's
 * bundle and `resources` are files, so neither is touched.
 */
const SERVER_MODULE_FOLDERS = ['electron', 'shared', 'desktop'] as const;
/** Parts of the build output only the repository's own tools read. */
const DIST_SKIPPED = ['scripts', '.tsbuildinfo'] as const;
/**
 * Folders of a package that no program loads: its sources beside the build, documentation, and what a native module
 * is compiled from. Named by package, since `src` is the build itself in other packages.
 */
const PACKAGE_FOLDERS_SKIPPED: Readonly<Record<string, readonly string[]>> = {
  effect: ['src', 'ai-docs'],
  'node-pty': ['src', 'deps', 'third_party', 'scripts', 'typings'],
  typescript: ['bin'],
};
/** Only Electron's main process loads these: its updater. The server's updates are the shell's (desktop/update). */
const PACKAGES_SKIPPED: ReadonlySet<string> = new Set(['electron-updater']);
const FILE_ENDINGS_SKIPPED = ['.d.ts', '.d.mts', '.d.cts', '.map', '.md', '.tsbuildinfo'] as const;

export interface StagedServer {
  readonly folder: string;
  /** The server's own modules, and how many of their imports are now read on first use. */
  readonly modules: { readonly files: number; readonly importsDeferred: number; readonly importsKept: number };
  /** The packages copied, by name: what a reader checks against `dependencies`. */
  readonly packages: readonly string[];
}

/** Copies the built server into `target`, which is made anew. Throws when the tree is not built. */
export function stageServer(target: string): StagedServer {
  const dist = path.join(ROOT, 'dist');
  for (const needed of ['electron/serve.js', 'renderer/index.html', 'electron/preload/frameScript.js']) {
    if (!fs.existsSync(path.join(dist, needed))) {
      throw new Error(`dist/${needed} is missing: run \`bun run build\` first`);
    }
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(dist, path.join(target, 'dist'), {
    recursive: true,
    filter: (source) => !DIST_SKIPPED.some((skipped) => source === path.join(dist, skipped)) && keepsFile(source),
  });

  const manifest = readManifest(path.join(ROOT, 'package.json'));
  fs.writeFileSync(
    path.join(target, 'package.json'),
    `${JSON.stringify({ name: manifest['name'], productName: manifest['productName'], version: manifest['version'], private: true }, undefined, 2)}\n`,
  );
  // The entry is not the server itself, so that the server's own files keep the paths they have in a checkout.
  fs.writeFileSync(path.join(target, 'main.js'), "'use strict';\nrequire('./dist/electron/serve.js');\n");

  const packages = copyPackages(dependencyNames(manifest, 'dependencies'), path.join(target, 'node_modules'));
  return { folder: target, packages, modules: deferImports(path.join(target, 'dist')) };
}

/**
 * Rewrites every module of the staged server to load its imports on first use. Each folder is listed once and each
 * file rewritten once; a module the rewrite cannot keep a valid program throws, which stops the packaging.
 */
function deferImports(dist: string): StagedServer['modules'] {
  let files = 0;
  let importsDeferred = 0;
  let importsKept = 0;
  for (const folder of SERVER_MODULE_FOLDERS) {
    const root = path.join(dist, folder);
    if (!fs.existsSync(root)) {
      continue;
    }
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) {
        continue;
      }
      const file = path.join(entry.parentPath, entry.name);
      const source = fs.readFileSync(file, 'utf8');
      const rewritten = loadOnFirstUse(source, file);
      files += 1;
      importsDeferred += rewritten.deferred;
      importsKept += rewritten.redeclared;
      if (rewritten.text !== source) {
        fs.writeFileSync(file, rewritten.text);
      }
    }
  }
  return { files, importsDeferred, importsKept };
}

/**
 * Copies each named package and every package it needs. The install is flat (Bun hoists), so a package is looked for
 * at the top of `node_modules`; one that keeps a copy of its own inside it is copied with that copy. Each package is
 * visited once: the queue only ever takes names not seen before.
 */
function copyPackages(first: readonly string[], target: string): readonly string[] {
  const modules = path.join(ROOT, 'node_modules');
  const seen = new Set<string>(first.filter((name) => !PACKAGES_SKIPPED.has(name)));
  const queue = [...seen];
  const copied: string[] = [];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const source = path.join(modules, name);
    if (!fs.existsSync(path.join(source, 'package.json'))) {
      continue; // An optional package of another platform, which was never installed.
    }
    const manifest = readManifest(path.join(source, 'package.json'));
    if (!runsHere(manifest)) {
      continue;
    }
    const skipped = (PACKAGE_FOLDERS_SKIPPED[name] ?? []).map((folder) => path.join(source, folder));
    fs.cpSync(source, path.join(target, name), {
      recursive: true,
      // Followed, not copied as links: the folder must hold the files themselves.
      dereference: true,
      filter: (file) => !skipped.includes(file) && keepsFile(file) && !isForeignPrebuild(name, source, file),
    });
    copied.push(name);
    for (const needed of [...dependencyNames(manifest, 'dependencies'), ...dependencyNames(manifest, 'optionalDependencies')]) {
      if (!seen.has(needed) && !PACKAGES_SKIPPED.has(needed)) {
        seen.add(needed);
        queue.push(needed);
      }
    }
  }
  return copied.sort();
}

function keepsFile(file: string): boolean {
  return !FILE_ENDINGS_SKIPPED.some((ending) => file.endsWith(ending));
}

/** node-pty ships its compiled module for every system in one package; only this system's is loaded (its lib/utils.js). */
function isForeignPrebuild(name: string, source: string, file: string): boolean {
  if (name !== 'node-pty') {
    return false;
  }
  const prebuilds = path.join(source, 'prebuilds');
  const inside = path.relative(prebuilds, file);
  if (inside === '' || inside.startsWith('..')) {
    return false;
  }
  return inside.split(path.sep)[0] !== `${process.platform}-${process.arch}`;
}

/** Whether a package that names the systems it runs on (a compiled module's `os`, `cpu` and `libc`) names this one. */
function runsHere(manifest: Readonly<Record<string, unknown>>): boolean {
  const allows = (field: string, value: string): boolean => {
    const listed = manifest[field];
    return !Array.isArray(listed) || listed.includes(value);
  };
  return allows('os', process.platform) && allows('cpu', process.arch) && allows('libc', libcName());
}

/** `glibc` or `musl` on Linux, as packages spell it; a name no package lists elsewhere, where the field is not used. */
function libcName(): string {
  if (process.platform !== 'linux') {
    return 'none';
  }
  const report: unknown = process.report.getReport();
  const header = isRecord(report) ? report['header'] : undefined;
  return isRecord(header) && typeof header['glibcVersionRuntime'] === 'string' ? 'glibc' : 'musl';
}

function dependencyNames(manifest: Readonly<Record<string, unknown>>, field: 'dependencies' | 'optionalDependencies'): readonly string[] {
  const listed = manifest[field];
  return isRecord(listed) ? Object.keys(listed) : [];
}

function readManifest(file: string): Readonly<Record<string, unknown>> {
  const manifest: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(manifest)) {
    throw new Error(`${file} is not a package manifest`);
  }
  return manifest;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const target = process.argv[2];
  if (target === undefined) {
    throw new Error('Usage: node desktop/scripts/stageServer.mts <target-folder>');
  }
  const staged = stageServer(path.resolve(target));
  console.log(`${staged.folder}: ${staged.packages.length} packages`);
}
