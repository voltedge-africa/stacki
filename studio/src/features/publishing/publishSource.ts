import assert from 'node:assert/strict';
import { mkdir, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { Effect } from 'effect';
import { err, ok, type Result } from '../../../vendor/webstudio/shared/core/result';
import { publishRecords, PublishRecordsFailure } from '../../../vendor/webstudio/electron/project/publishRecords';
import { runToResult } from '../../../vendor/webstudio/electron/lib/processRunner';
import { metadataFiles } from '../settings/projectMetadata';
import { readAssetState } from '../assets/assetState';
import { filePath } from '../../shared/validation';
import { STUDIO_PUBLISH_LIMITS as limits } from './publishLimits';
import { inventoryFiles, requireDisk } from './publishInventory';
import { studioGit, publishGitEnvironment, publishObject, type PublishGit } from './publishGit';
import { attempt, studioResult, toResult, StudioFailure } from './publishFailure';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';

import type { PublishedFile, PublishSource } from '../../shared/publishSource';
export type { PublishedFile, PublishSource } from '../../shared/publishSource';

/** Capture immutable Git objects while the collaboration coordinator holds edits. */
export const captureSource = Effect.fnUntraced(function* (
  root: string,
  temporary: string,
  options: { readonly assetRoot?: string } = {},
): Effect.fn.Return<PublishSource, StudioFailure> {
  const starts = yield* attempt(() => sourceRoots(root));
  const inventory = yield* inventoryFiles(root, starts, limits.sourceBytesMax);
  yield* attempt(() => mkdir(temporary, { recursive: true, mode: 0o700 }));
  yield* requireDisk(temporary, inventory.bytes);
  const git = { root, directory: path.join(temporary, 'objects.git') };
  yield* studioGit(git, ['init', '--bare', git.directory]);
  const identifier = yield* captureTree(git, inventory.files, temporary);
  const files = yield* treeFiles(git, identifier);
  const assets = yield* attempt(() => readAssetState(options.assetRoot ?? root));
  const present = new Set(files.map((file) => file.path));
  return { git, tree: identifier, files, deleted: assets.deleted.filter((file) => !present.has(file)) };
});

/** The Promise edge of `captureSource`, for callers not yet converted. */
export function capturePublishSource(root: string, temporary: string, options: { readonly assetRoot?: string } = {}): Promise<Result<PublishSource>> {
  return toResult(captureSource(root, temporary, options));
}

export const treeFiles = Effect.fnUntraced(function* (
  git: PublishGit,
  tree: string,
  options: { readonly symbolicLinks?: 'skip' | 'reject' } = {},
): Effect.fn.Return<readonly PublishedFile[], StudioFailure> {
  assert(/^[a-f0-9]{40}$/.test(tree), 'Captured tree has a valid identifier');
  const files: PublishedFile[] = [];
  let bytes = 0;
  const visit = (record: string): Effect.Effect<void, PublishRecordsFailure> => {
    // Startup omits links from its checkout; captures still reject links by default.
    // The record reader bounds every entry, including links omitted from the manifest.
    if (options.symbolicLinks === 'skip') {
      if (record.startsWith('120000 blob ')) {
        return Effect.void;
      }
    }
    const parsed = parsePublishTreeFile(record);
    if (!parsed.ok) {
      return Effect.fail(new PublishRecordsFailure({ problem: parsed.error }));
    }
    bytes += parsed.value.size;
    if (bytes > limits.sourceBytesMax) {
      return Effect.fail(new PublishRecordsFailure({ problem: { code: 'size', ...described('publish.studio.error.sourceTooLarge') } }));
    }
    files.push(parsed.value);
    return Effect.void;
  };
  yield* publishRecords(git.root, ['ls-tree', '-r', '-l', '-z', tree], publishGitEnvironment(git), visit).pipe(
    Effect.mapError((failure) => new StudioFailure({ problem: failure.problem })),
  );
  return files;
});

/** The Promise edge of `treeFiles`, for callers not yet converted. */
export async function publishTreeFiles(
  git: PublishGit,
  tree: string,
  options: { readonly symbolicLinks?: 'skip' | 'reject' } = {},
): Promise<Result<readonly PublishedFile[]>> {
  const result = await runToResult(treeFiles(git, tree, options));
  return result.ok ? ok(result.value) : err(result.error.problem);
}

export function parsePublishTreeFile(value: string): Result<PublishedFile> {
  const match = /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)\t(.+)$/.exec(value);
  if (!match) {
    return err({ code: 'tree', ...described('publish.studio.error.noLinks') });
  }
  const [, mode, sha, rawSize, file] = match;
  const size = Number(rawSize);
  if (
    (mode !== '100644' && mode !== '100755') ||
    sha === undefined ||
    file === undefined ||
    !Number.isSafeInteger(size) ||
    size > limits.fileBytesMax ||
    file.split('/').some((part) => ['', '..', '.', '.git'].includes(part.toLowerCase())) ||
    /^[a-z]:/i.test(file) ||
    file.startsWith('/') ||
    /[\x00-\x1f\\]/.test(file)
  ) {
    return err({ code: 'tree', ...described('publish.studio.error.fileInvalid') });
  }
  return ok({ path: file, sha, mode, size });
}

export async function sourceRoots(root: string): Promise<readonly string[]> {
  const starts: string[] = [];
  for (const directory of ['src', 'public']) {
    const info = await lstat(path.join(root, directory)).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    });
    if (info) {
      starts.push(directory);
    }
  }
  for (const file of await metadataFiles(root)) {
    starts.push(filePath(file));
  }
  return starts;
}

const captureTree = Effect.fnUntraced(function* (git: PublishGit, files: readonly string[], temporary: string): Effect.fn.Return<string, StudioFailure> {
  const list = path.join(temporary, 'paths');
  yield* attempt(() => writeFile(list, files.join('\0') + (files.length ? '\0' : '')));
  if (files.length > 0) {
    yield* studioGit(git, ['--literal-pathspecs', 'add', '--force', '--pathspec-from-file=' + list, '--pathspec-file-nul']);
  } else {
    yield* studioGit(git, ['read-tree', '--empty']);
  }
  const tree = yield* studioGit(git, ['write-tree']);
  return yield* studioResult(publishObject(tree));
});
