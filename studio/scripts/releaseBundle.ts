import { projectScripts } from './projectScripts';
import { RELEASE_DIRECTORIES, RELEASE_EXCLUDED_FILES, RELEASE_FILES } from './releaseFiles';
import { RELEASE_COMMENT_FILE, stripReleaseComments } from './releaseComments';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { LEGACY_CLIENTS, parseRelease, releaseVersion, RELEASE_BYTES_MAX, RELEASE_FILES_MAX, type StudioRelease } from '../src/features/updates/release';
import { record } from '../src/shared/validation';

// The release file, built in memory so `release.ts` writes it and test/releaseSize.test.ts
// measures exactly the bytes that ship.

// Every Desktop and Studio up to 1.4.23 reads at most 32,000,000 bytes of release JSON
// (LEGACY_CLIENTS), and that bound is fixed in their code: a larger file can never reach them.
// Clients from 1.4.24 accept RELEASE_BYTES_MAX, but until LEGACY_CLIENTS.untilDay the release
// stays under the old bound with room to spare, so growth is caught by the test gate before it
// reaches users whose update fails (1.4.18 shipped 32,255,496 bytes). The room was a full megabyte
// until 1.4.25 (31,691,276 bytes); on 2026-12-04 the owner approved a target up to the old bound,
// and 200,000 bytes of room were kept. The longer product name and the embedded Barlow face (src/app/barlow.css,
// about 90,000 bytes) took the release to 31,909,986 bytes on 2026-12-26, so 50,000 bytes of room are kept now.
export const RELEASE_SERIALIZED_BYTES_TARGET = 31_950_000;
assertBundle(RELEASE_SERIALIZED_BYTES_TARGET < LEGACY_CLIENTS.releaseBytesMax, 'The release target sits under the limit old clients enforce');
assertBundle(LEGACY_CLIENTS.releaseBytesMax <= RELEASE_BYTES_MAX, 'A client never accepts less than the clients before it');

// The same holds for the file count: clients up to 1.4.23 refuse more than 3,000 files. That bound is the only one
// here, with no lower target (the owner's decision, 2026-12-24): it is the real limit, and it ends at untilDay.
assertBundle(LEGACY_CLIENTS.releaseFilesMax <= RELEASE_FILES_MAX, 'A client never accepts fewer files than the clients before it');

/** The Studio release for the tree at `root`, as installers parse it. */
export async function buildRelease(root: string): Promise<StudioRelease> {
  const excluded: ReadonlySet<string> = new Set(RELEASE_EXCLUDED_FILES);
  const version = releaseVersion(record(JSON.parse(await readFile(path.join(root, 'src/shared/release.json'), 'utf8')))['version']);
  const files: { path: string; content: string }[] = [];
  async function collect(relative: string): Promise<void> {
    if (relative.split('/').length > 20) {
      throw new Error('Release tree is too deep');
    }
    const entries = await readdir(path.join(root, relative), { withFileTypes: true });
    for (const entry of entries) {
      const file = path.posix.join(relative, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error('Release source must not contain symlinks');
      }
      if (entry.isDirectory()) {
        await collect(file);
      } else if (excluded.has(file)) {
        continue;
      } else {
        checkLegacyFileCount(files.length + 1);
        const content = await readFile(path.join(root, file), 'utf8');
        files.push({ path: file, content: RELEASE_COMMENT_FILE.test(file) ? stripReleaseComments(file, content) : content });
      }
    }
  }
  for (const directory of RELEASE_DIRECTORIES) {
    await collect(directory);
  }
  for (const file of RELEASE_FILES) {
    checkLegacyFileCount(files.length + 1);
    files.push({ path: file, content: releaseRootFile(file, version, await readFile(path.join(root, file), 'utf8')) });
  }
  return parseRelease({
    format: 1,
    version,
    files: files.sort((left, right) => left.path.localeCompare(right.path)),
  });
}

/** The bytes the release file holds; this, not the sum of file contents, is what clients bound. */
export function serializeRelease(release: StudioRelease): string {
  const text = JSON.stringify(release);
  const bytes = Buffer.byteLength(text, 'utf8');
  // Held to the old clients' bound, not this client's, until the owner's date (LEGACY_CLIENTS).
  if (bytes > LEGACY_CLIENTS.releaseBytesMax) {
    throw new Error(
      `Studio release is ${bytes} bytes; Desktop and Studio up to ${LEGACY_CLIENTS.lastVersion} refuse more than ${LEGACY_CLIENTS.releaseBytesMax}`,
    );
  }
  return text;
}

// Asked before each file is added, so the walk stops at the bound and the root files count against it too.
function checkLegacyFileCount(count: number): void {
  if (count > LEGACY_CLIENTS.releaseFilesMax) {
    throw new Error(
      `Release file limit exceeded: clients up to ${LEGACY_CLIENTS.lastVersion} refuse more than ${LEGACY_CLIENTS.releaseFilesMax} files; ` +
        'drop vendored files Studio does not import from scripts/shared-source.json',
    );
  }
}

function releaseRootFile(file: string, version: string, text: string): string {
  if (file === 'package.json' || file === 'package-lock.json') {
    const value = record(JSON.parse(text));
    value['version'] = version;
    if (file === 'package.json') {
      value['scripts'] = projectScripts;
    }
    if (file === 'package-lock.json') {
      record(record(value['packages'])[''])['version'] = version;
    }
    return JSON.stringify(value, null, 2) + '\n';
  }
  if (file === '.gitignore') {
    return text.replace('vendor/webstudio/\n', '');
  }
  return text;
}

function assertBundle(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}
