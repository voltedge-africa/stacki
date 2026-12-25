#!/usr/bin/env node
// Builds Stacki's own Linux x64 shell: Neutralino at the pinned source tag with the patches in `desktop/shell/patches`
// (desktop/README.md, "Our own Linux shell"). No root: the development packages the build needs and this machine lacks
// are downloaded with apt and unpacked into a folder of their own.
//
//   node desktop/scripts/buildShell.mts [--unpatched]
//
// `desktop/neutralino.lock.json` (`shellBuild`) pins the source commit, each patch's checksum and the packages. The
// built program is cached under `~/.cache/stacki-shell-build`, named by a checksum of those. A machine that cannot
// build gets the reason as a value; a source or a patch that is not the pinned one throws.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from '../bridge/shellResult.ts';

const DESKTOP_FOLDER = path.resolve(import.meta.dirname, '..');
const REPOSITORY_FOLDER = path.resolve(DESKTOP_FOLDER, '..');
const CACHE_FOLDER = path.join(os.homedir(), '.cache', 'stacki-shell-build');
/** Changes when this script would build something else from the same pins. */
const RECIPE = 1;
const PROGRAM = 'neutralino-linux_x64';
const TRIPLET = 'x86_64-linux-gnu';
/** Needed in the sysroot though its name does not end in `-dev`: gtk's pkg-config file names it. */
const EXTRA_PACKAGE = 'wayland-protocols';
const TOOLS = ['git', 'cmake', 'g++', 'gcc', 'pkg-config', 'apt-get', 'dpkg', 'strip'] as const;

export interface ShellPatch {
  readonly file: string;
  readonly sha256: string;
}

export interface ShellBuildPin {
  readonly repository: string;
  readonly tag: string;
  readonly commit: string;
  readonly patches: readonly ShellPatch[];
  readonly packages: readonly string[];
}

export type ShellBuild = { readonly ok: true; readonly program: string } | { readonly ok: false; readonly reason: string };

export function parseShellBuildPin(lock: unknown): ShellBuildPin {
  const pin = isRecord(lock) ? lock['shellBuild'] : undefined;
  if (!isRecord(pin)) {
    throw new Error('neutralino.lock.json has no shellBuild');
  }
  const { patches, packages } = pin;
  if (!Array.isArray(patches) || !Array.isArray(packages)) {
    throw new Error('neutralino.lock.json: shellBuild needs `patches` and `packages`');
  }
  return {
    repository: textOf(pin, 'repository'),
    tag: textOf(pin, 'tag'),
    commit: textOf(pin, 'commit'),
    patches: patches.map((patch: unknown) => {
      if (!isRecord(patch)) {
        throw new Error('neutralino.lock.json: a patch is not an object');
      }
      return { file: textOf(patch, 'file'), sha256: textOf(patch, 'sha256') };
    }),
    packages: packages.map(String),
  };
}

function textOf(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`neutralino.lock.json: shellBuild needs \`${key}\``);
  }
  return value;
}

export function readShellBuildPin(): ShellBuildPin {
  return parseShellBuildPin(JSON.parse(fs.readFileSync(path.join(DESKTOP_FOLDER, 'neutralino.lock.json'), 'utf8')));
}

/** The built program, from the cache or built now. `patched: false` builds the source as released, to tell a patch's fault from the build's. */
export function buildShell(options: { readonly patched: boolean } = { patched: true }): ShellBuild {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return { ok: false, reason: `our own shell is built for Linux x64 only, not ${process.platform}-${process.arch}` };
  }
  const pin = readShellBuildPin();
  const patches = options.patched ? pin.patches.map(checkedPatch) : [];
  const key = createHash('sha256')
    .update(JSON.stringify([RECIPE, pin.commit, options.patched ? pin.patches.map((patch) => patch.sha256) : [], pin.packages]))
    .digest('hex')
    .slice(0, 16);
  const program = path.join(CACHE_FOLDER, key, PROGRAM);
  if (fs.existsSync(program)) {
    return { ok: true, program };
  }
  const missing = TOOLS.filter((tool) => !onPath(tool));
  if (missing.length > 0) {
    return { ok: false, reason: `this machine has no ${missing.join(', ')}` };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-shell-'));
  try {
    const source = path.join(work, 'source');
    run('git', ['clone', '--quiet', '--depth=1', `--branch=${pin.tag}`, pin.repository, source], {});
    const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (commit !== pin.commit) {
      throw new PinMismatch(`${pin.tag} is commit ${commit}, pinned ${pin.commit}`);
    }
    for (const patch of patches) {
      run('git', ['-C', source, 'apply', '--whitespace=nowarn', patch], {});
    }
    compile(source, prepareSysroot(pin.packages));
    fs.mkdirSync(path.dirname(program), { recursive: true });
    // Copied beside and renamed: a build that is stopped half way leaves no program under the cached name.
    const unfinished = `${program}.unfinished`;
    fs.copyFileSync(path.join(source, 'bin', PROGRAM), unfinished);
    run('strip', ['--strip-all', unfinished], {});
    fs.chmodSync(unfinished, 0o755);
    fs.renameSync(unfinished, program);
    return { ok: true, program };
  } catch (error: unknown) {
    if (error instanceof PinMismatch) {
      throw error;
    }
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

class PinMismatch extends Error {}

function checkedPatch(patch: ShellPatch): string {
  const file = path.join(REPOSITORY_FOLDER, patch.file);
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (sha256 !== patch.sha256) {
    throw new PinMismatch(`${patch.file} is not the pinned one: sha256 ${sha256}, expected ${patch.sha256}`);
  }
  return file;
}

function onPath(tool: string): boolean {
  return (process.env['PATH'] ?? '').split(path.delimiter).some((folder) => folder !== '' && fs.existsSync(path.join(folder, tool)));
}

function run(program: string, parameters: readonly string[], options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv }): void {
  execFileSync(program, parameters, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
}

/** Of what `apt-get -s install` says it would do, the packages the build reads and this machine lacks. Runtime libraries are left alone. */
export function packagesToUnpack(simulation: string): readonly string[] {
  const names = simulation
    .split('\n')
    .map((line) => /^Inst (\S+) /.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
  return names.filter((name) => !name.includes(':') && (name.endsWith('-dev') || name === EXTRA_PACKAGE));
}

/** A folder holding the development files this machine lacks, as `<folder>/usr/…`. */
function prepareSysroot(packages: readonly string[]): string {
  const sysroot = path.join(CACHE_FOLDER, 'sysroot');
  const simulation = execFileSync('apt-get', ['-s', 'install', '--no-install-recommends', ...packages], { encoding: 'utf8' });
  const needed = [...packagesToUnpack(simulation)].sort();
  const marker = path.join(sysroot, 'packages.txt');
  const wanted = `${needed.join('\n')}\n`;
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === wanted) {
    return sysroot;
  }
  fs.rmSync(sysroot, { recursive: true, force: true });
  fs.mkdirSync(sysroot, { recursive: true });
  if (needed.length > 0) {
    const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-shell-packages-'));
    try {
      run('apt-get', ['download', ...needed], { cwd: downloads });
      for (const archive of fs.readdirSync(downloads)) {
        run('dpkg', ['-x', path.join(downloads, archive), sysroot], {});
      }
    } finally {
      fs.rmSync(downloads, { recursive: true, force: true });
    }
    repointLibraries(sysroot);
    repointPackageFiles(sysroot);
  }
  fs.writeFileSync(marker, wanted);
  return sysroot;
}

// A `-dev` package's `libX.so` is a link to the library beside it, which the runtime package put in the system's folder.
function repointLibraries(sysroot: string): void {
  const folder = path.join(sysroot, 'usr', 'lib', TRIPLET);
  for (const entry of fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : []) {
    const link = path.join(folder, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(link)) {
      const target = path.join('/usr/lib', TRIPLET, path.basename(fs.readlinkSync(link)));
      fs.rmSync(link);
      fs.symlinkSync(target, link);
    }
  }
}

// The packages' pkg-config files say `/usr`; theirs is the sysroot's. The system's own files stay as they are.
function repointPackageFiles(sysroot: string): void {
  for (const folder of packageFileFolders(sysroot)) {
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      const file = path.join(folder, name);
      if (name.endsWith('.pc')) {
        const text = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(
          file,
          text.replace(/^(\w+)=\/usr\b/gm, (_, variable: string) => `${variable}=${sysroot}/usr`),
        );
      }
    }
  }
}

function packageFileFolders(sysroot: string): readonly string[] {
  return [path.join(sysroot, 'usr', 'lib', TRIPLET, 'pkgconfig'), path.join(sysroot, 'usr', 'share', 'pkgconfig')];
}

function compile(source: string, sysroot: string): void {
  const include = path.join(sysroot, 'usr', 'include');
  // `-idirafter`: the system's headers are found first, the sysroot fills what they lack.
  const flags = `-idirafter ${include} -idirafter ${path.join(include, TRIPLET)} -ffile-prefix-map=${source}=neutralino`;
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PKG_CONFIG_PATH: packageFileFolders(sysroot).join(path.delimiter),
    CFLAGS: flags,
    CXXFLAGS: flags,
    // The C++ library goes into the program, so it asks no newer one of the machine that runs it than the release does.
    LDFLAGS: `-L${path.join(sysroot, 'usr', 'lib', TRIPLET)} -static-libstdc++ -static-libgcc`,
  };
  const build = path.join(source, 'build');
  const generator = onPath('ninja') ? ['-G', 'Ninja'] : [];
  run('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', ...generator], { env: environment });
  run('cmake', ['--build', build, '--parallel', String(os.availableParallelism())], { env: environment });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const built = buildShell({ patched: !process.argv.includes('--unpatched') });
  if (built.ok) {
    console.log(built.program);
  } else {
    console.error(`The shell was not built: ${built.reason}`);
    process.exitCode = 1;
  }
}
