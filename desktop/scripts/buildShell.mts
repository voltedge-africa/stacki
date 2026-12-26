#!/usr/bin/env node
// Builds Webstudio's own Linux x64 shell: Neutralino at the pinned source tag with the patches in `desktop/shell/patches`
// (desktop/README.md, "Our own Linux shell"). No root.
//
// With podman or docker it builds inside a pinned image of the oldest distribution the program should run on, because a
// program asks for the C library of the system that built it, or a newer one. Without them it builds on this machine, and
// says which C library the result asks for; the development packages this machine lacks are then downloaded with apt and
// unpacked into a folder of their own.
//
//   node desktop/scripts/buildShell.mts [--unpatched]
//
// `desktop/neutralino.lock.json` (`shellBuild`) pins the source commit, each patch's checksum, the image and the
// packages. The built program is cached under `~/.cache/webstudio-shell-build`, named by a checksum of those. A machine that cannot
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
const CACHE_FOLDER = path.join(os.homedir(), '.cache', 'webstudio-shell-build');
/** Changes when this script would build something else from the same pins. */
const RECIPE = 3;
const PROGRAM = 'neutralino-linux_x64';
const TRIPLET = 'x86_64-linux-gnu';
/** Needed in the sysroot though its name does not end in `-dev`: gtk's pkg-config file names it. */
const EXTRA_PACKAGE = 'wayland-protocols';
const HOST_TOOLS = ['cmake', 'g++', 'gcc', 'pkg-config', 'apt-get', 'dpkg', 'strip'] as const;
const CONTAINER_ENGINES = ['podman', 'docker'] as const;
/** What the image needs beside the pinned packages. */
const IMAGE_TOOLS = ['build-essential', 'ca-certificates', 'cmake', 'git', 'ninja-build', 'pkg-config'] as const;
/** The C++ library goes into the program, so it asks no newer one of the machine that runs it than its build's system has. */
const LINK_FLAGS = '-static-libstdc++ -static-libgcc';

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
  /** The image the program is built in, and the C library that image has: the newest one the program may ask for. */
  readonly container: {
    readonly image: string;
    readonly glibc: string;
    /** The day of Ubuntu's archive the build's tools come from, so that the same pins build the same program. */
    readonly snapshot: string;
    /** The program that build makes. */
    readonly sha256: string;
  };
}

type ContainerEngine = (typeof CONTAINER_ENGINES)[number];

export type ShellBuild =
  /** `warning`: the program was built on this machine, so it runs on fewer systems than a release's should. */
  { readonly ok: true; readonly program: string; readonly warning?: string } | { readonly ok: false; readonly reason: string };

export function parseShellBuildPin(lock: unknown): ShellBuildPin {
  const pin = isRecord(lock) ? lock['shellBuild'] : undefined;
  if (!isRecord(pin)) {
    throw new Error('neutralino.lock.json has no shellBuild');
  }
  const { patches, packages, container } = pin;
  if (!Array.isArray(patches) || !Array.isArray(packages) || !isRecord(container)) {
    throw new Error('neutralino.lock.json: shellBuild needs `patches`, `packages` and `container`');
  }
  const image = textOf(container, 'image');
  if (!image.includes('@sha256:')) {
    throw new Error('neutralino.lock.json: the image of shellBuild is not pinned by digest');
  }
  return {
    container: { image, glibc: textOf(container, 'glibc'), snapshot: textOf(container, 'snapshot'), sha256: textOf(container, 'sha256') },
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
  const patches = options.patched ? pin.patches : [];
  const source: Source = { pin, patches: patches.map(checkedPatch) };
  const keyOf = (where: string): string =>
    createHash('sha256')
      .update(JSON.stringify([RECIPE, where, pin.commit, patches.map((patch) => patch.sha256), pin.packages]))
      .digest('hex')
      .slice(0, 16);

  const engine = CONTAINER_ENGINES.find((name) => onPath(name) && succeeds(name, ['info']));
  let whyNotContainer = 'neither podman nor docker answers';
  if (engine !== undefined) {
    const built = cachedOrBuilt(keyOf(`${pin.container.image} ${pin.container.snapshot}`), ['git'], (work) => compileInContainer(engine, source, work));
    if (built.ok) {
      requireGlibcAtMost(built.program, pin.container.glibc);
      // A patched program is the one a release ships, so it is held to its checksum like the released one.
      if (options.patched) {
        requireChecksum(built.program, pin.container.sha256);
      }
      return built;
    }
    whyNotContainer = built.reason;
  }
  const built = cachedOrBuilt(keyOf('this machine'), ['git', ...HOST_TOOLS], (work) => compileOnHost(source, work));
  if (!built.ok) {
    return { ok: false, reason: `${built.reason} (and no container build: ${whyNotContainer})` };
  }
  const glibc = highestGlibc(fs.readFileSync(built.program));
  const warning = `built on this machine, not in the pinned image (${whyNotContainer}): the shell needs glibc ${glibc ?? 'unknown'} or newer`;
  return { ...built, warning };
}

interface Source {
  readonly pin: ShellBuildPin;
  /** Paths of the patches to apply, their checksums already held against the pin. */
  readonly patches: readonly string[];
}

/** `compile` gets an empty folder and answers the program it made there. */
function cachedOrBuilt(key: string, tools: readonly string[], compile: (work: string) => string): ShellBuild {
  const program = path.join(CACHE_FOLDER, key, PROGRAM);
  if (fs.existsSync(program)) {
    return { ok: true, program };
  }
  const missing = tools.filter((tool) => !onPath(tool));
  if (missing.length > 0) {
    return { ok: false, reason: `this machine has no ${missing.join(', ')}` };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-shell-'));
  try {
    const compiled = compile(work);
    fs.mkdirSync(path.dirname(program), { recursive: true });
    // Copied beside and renamed: a build that is stopped half way leaves no program under the cached name.
    const unfinished = `${program}.unfinished`;
    fs.copyFileSync(compiled, unfinished);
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

/** The pinned source in `<work>/source`, patched. */
function fetchSource({ pin, patches }: Source, work: string): string {
  const source = path.join(work, 'source');
  run('git', ['clone', '--quiet', '--depth=1', `--branch=${pin.tag}`, pin.repository, source], {});
  const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (commit !== pin.commit) {
    throw new PinMismatch(`${pin.tag} is commit ${commit}, pinned ${pin.commit}`);
  }
  for (const patch of patches) {
    run('git', ['-C', source, 'apply', '--whitespace=nowarn', patch], {});
  }
  return source;
}

// The image is the pinned one with the build's tools in it, kept under a name made of both, so apt runs once per pin.
function compileInContainer(engine: ContainerEngine, source: Source, work: string): string {
  const packages = [...IMAGE_TOOLS, ...source.pin.packages];
  const recipe = [
    `FROM ${source.pin.container.image}`,
    // The snapshot's server answers over HTTPS alone, and the bare image has no certificates to check it with.
    'RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates',
    `RUN sed -i -E 's#http://(archive|security)\\.ubuntu\\.com/ubuntu/?#http://snapshot.ubuntu.com/ubuntu/${source.pin.container.snapshot}/#g' /etc/apt/sources.list`,
    `RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${packages.join(' ')}`,
    // The build asks git for the commit, of a folder another user may own as the container sees it.
    "RUN git config --system --add safe.directory '*'",
    '',
  ].join('\n');
  const tag = `localhost/webstudio-shell-build:${createHash('sha256').update(recipe).digest('hex').slice(0, 16)}`;
  if (!succeeds(engine, ['image', 'inspect', tag])) {
    const context = path.join(work, 'image');
    fs.mkdirSync(context);
    fs.writeFileSync(path.join(context, 'Containerfile'), recipe);
    run(engine, ['build', '--tag', tag, '--file', path.join(context, 'Containerfile'), context], {});
  }
  const folder = fetchSource(source, work);
  const flags = '-ffile-prefix-map=/source=neutralino';
  const commands = [
    'cmake -S /source -B /source/build -G Ninja -DCMAKE_BUILD_TYPE=Release',
    `cmake --build /source/build --parallel ${String(os.availableParallelism())}`,
    `strip --strip-all /source/bin/${PROGRAM}`,
  ].join(' && ');
  // Docker's root is the machine's: without `--user` the build would leave files that only root can remove. Rootless
  // podman's root is already this user.
  const user = engine === 'docker' ? ['--user', `${String(process.getuid?.())}:${String(process.getgid?.())}`] : [];
  const environment = ['--env', `CFLAGS=${flags}`, '--env', `CXXFLAGS=${flags}`, '--env', `LDFLAGS=${LINK_FLAGS}`];
  // `label=disable`: a system with SELinux would otherwise keep the container out of the folder.
  const options = ['run', '--rm', '--security-opt', 'label=disable', ...user, ...environment, '--volume', `${folder}:/source`];
  run(engine, [...options, tag, 'sh', '-c', commands], {});
  return path.join(folder, 'bin', PROGRAM);
}

function compileOnHost(source: Source, work: string): string {
  const folder = fetchSource(source, work);
  compile(folder, prepareSysroot(source.pin.packages));
  const program = path.join(folder, 'bin', PROGRAM);
  run('strip', ['--strip-all', program], {});
  return program;
}

function requireChecksum(program: string, pinned: string): void {
  const sha256 = createHash('sha256').update(fs.readFileSync(program)).digest('hex');
  if (sha256 !== pinned) {
    throw new PinMismatch(`${program} is not the pinned one: sha256 ${sha256}, expected ${pinned} (shellBuild.container.sha256)`);
  }
}

/** The newest `GLIBC_x.y` a program names among the symbols it needs; undefined when it names none. */
export function highestGlibc(program: Buffer): string | undefined {
  const versions = [...program.toString('latin1').matchAll(/GLIBC_(\d+(?:\.\d+)+)\0/g)].map((match) => String(match[1]));
  return [...versions].sort(compareVersions).at(-1);
}

function compareVersions(left: string, right: string): number {
  return left.localeCompare(right, 'en', { numeric: true });
}

function requireGlibcAtMost(program: string, pinned: string): void {
  const needed = highestGlibc(fs.readFileSync(program));
  if (needed === undefined || compareVersions(needed, pinned) > 0) {
    throw new PinMismatch(`${program} asks for glibc ${needed ?? '(none found)'}, and the pinned image should give at most ${pinned}`);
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

function succeeds(program: string, parameters: readonly string[]): boolean {
  try {
    execFileSync(program, parameters, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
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
    const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-shell-packages-'));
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
    LDFLAGS: `-L${path.join(sysroot, 'usr', 'lib', TRIPLET)} ${LINK_FLAGS}`,
  };
  const build = path.join(source, 'build');
  const generator = onPath('ninja') ? ['-G', 'Ninja'] : [];
  run('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', ...generator], { env: environment });
  run('cmake', ['--build', build, '--parallel', String(os.availableParallelism())], { env: environment });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const built = buildShell({ patched: !process.argv.includes('--unpatched') });
  if (built.ok) {
    if (built.warning !== undefined) {
      console.warn(built.warning);
    }
    console.log(built.program);
  } else {
    console.error(`The shell was not built: ${built.reason}`);
    process.exitCode = 1;
  }
}
