import assert from 'node:assert/strict';
import { isStudioLocalPath } from '../../../vendor/webstudio/shared/properties/studioLocal';
import { opendir, lstat, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import { STUDIO_PUBLISH_LIMITS as limits } from './publishLimits';
import { Effect } from 'effect';
import { attempt, studioRefused, toResult, type StudioFailure } from './publishFailure';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';

export interface PublishInventory {
  readonly files: readonly string[];
  readonly bytes: number;
}

/** Directory handles and file metadata are consumed sequentially; no project bytes enter JS. */
export const inventoryFiles = Effect.fnUntraced(function* (
  root: string,
  starts: readonly string[],
  bytesMax: number,
): Effect.fn.Return<PublishInventory, StudioFailure> {
  assert(bytesMax > 0, 'Publish byte budget is positive');
  const deadline = Date.now() + limits.commandTimeoutMs;
  const pending = [...starts];
  const files: string[] = [];
  let bytes = 0;
  for (let index = 0; index < pending.length; index++) {
    if (Date.now() > deadline) {
      return yield* studioRefused({ code: 'timeout', ...described('publish.studio.error.inspectTimeout') });
    }
    const relative = pending[index];
    assert(relative !== undefined, 'Inventory cursor exists');
    const info = yield* attempt(() => lstat(path.join(root, relative)));
    if (info.isSymbolicLink()) {
      return yield* studioRefused({ code: 'link', ...described('publish.studio.error.symbolicLink', { path: relative }) });
    }
    if (info.isDirectory()) {
      const entries = yield* attempt(() => inventoryDirectory(root, relative, deadline));
      for (const entry of entries) {
        pending.push(entry);
      }
    } else if (info.isFile()) {
      bytes += info.size;
      files.push(relative);
      if (info.size > limits.fileBytesMax || bytes > bytesMax) {
        return yield* studioRefused({ code: 'size', ...described('publish.studio.error.sourceLimit') });
      }
    } else {
      return yield* studioRefused({ code: 'file', ...described('publish.studio.error.regularFile', { path: relative }) });
    }
  }
  return { files, bytes };
});

/** The Promise edge of `inventoryFiles`, for callers not yet converted. */
export function publishInventory(root: string, starts: readonly string[], bytesMax: number): Promise<Result<PublishInventory>> {
  return toResult(inventoryFiles(root, starts, bytesMax));
}

async function inventoryDirectory(root: string, relative: string, deadline: number): Promise<readonly string[]> {
  const directory = await opendir(path.join(root, relative));
  const files: string[] = [];
  for await (const entry of directory) {
    if (Date.now() > deadline) {
      throw new Error('Publish inspection exceeded ten minutes.');
    }
    const name = relative === '.' ? entry.name : relative + '/' + entry.name;
    if (excluded(name)) {
      continue;
    }
    if (/^(src|public)\//.test(name) && entry.name.startsWith('.')) {
      continue;
    }
    if (/[\x00-\x1f\\]/.test(name)) {
      throw new Error('Unsupported publish filename.');
    }
    files.push(name);
  }
  return files;
}

function excluded(file: string): boolean {
  return (
    file.split('/').some((part) => ['.git', 'node_modules', '.astro', 'dist', '.studio'].includes(part)) ||
    isStudioLocalPath(file) ||
    ['.webstudio/preview', '.webstudio/canvas'].includes(file) ||
    /^astro\.studio\.config\.[cm]?[jt]s$/.test(file)
  );
}

export const requireDisk = Effect.fnUntraced(function* (root: string, requiredBytes: number): Effect.fn.Return<void, StudioFailure> {
  assert(Number.isSafeInteger(requiredBytes), 'Disk requirement is an integer');
  assert(requiredBytes >= 0, 'Disk requirement is nonnegative');
  const space = yield* attempt(() => statfs(root));
  if (space.bavail * space.bsize < requiredBytes + limits.diskReserveBytes) {
    return yield* studioRefused({ code: 'disk', ...described('publish.studio.error.diskLowPublishing') });
  }
});

/** The Promise edge of `requireDisk`, for callers not yet converted. */
export function publishDisk(root: string, requiredBytes: number): Promise<Result<void>> {
  return toResult(requireDisk(root, requiredBytes));
}
