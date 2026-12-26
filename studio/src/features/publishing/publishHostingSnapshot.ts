import assert from 'node:assert/strict';
import { copyFile, mkdir, realpath, symlink, constants } from 'node:fs/promises';
import path from 'node:path';
import { Effect } from 'effect';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import { inventoryFiles, requireDisk } from './publishInventory';
import { attempt, studioRefused, toResult, type StudioFailure } from './publishFailure';
import { STUDIO_PUBLISH_LIMITS as limits } from './publishLimits';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';

/** Copy sequentially; reflinks save disk where available without sharing mutable file contents. */
export const hostingSnapshot = Effect.fnUntraced(function* (root: string, destination: string): Effect.fn.Return<void, StudioFailure> {
  assert(root !== destination, 'Hosting uses an isolated directory');
  assert(path.isAbsolute(destination), 'Hosting destination is absolute');
  const inventory = yield* inventoryFiles(root, ['.'], limits.hostingBytesMax);
  yield* attempt(() => mkdir(destination, { recursive: true, mode: 0o700 }));
  // Allow a full copy plus equally large output; never rely on reflink availability for capacity.
  yield* requireDisk(destination, inventory.bytes * 2);
  const deadline = Date.now() + limits.commandTimeoutMs;
  for (const file of inventory.files) {
    if (Date.now() > deadline) {
      return yield* studioRefused({ code: 'timeout', ...described('publish.studio.error.copyTimeout') });
    }
    const target = path.join(destination, file);
    yield* attempt(() => mkdir(path.dirname(target), { recursive: true }));
    yield* attempt(() => copyFile(path.join(root, file), target, constants.COPYFILE_FICLONE));
  }
  const dependencies = yield* attempt(() => realpath(path.join(root, 'node_modules')));
  yield* attempt(() => symlink(dependencies, path.join(destination, 'node_modules'), 'dir'));
});

/** The Promise edge of `hostingSnapshot`, for callers not yet converted. */
export function createHostingSnapshot(root: string, destination: string): Promise<Result<void>> {
  return toResult(hostingSnapshot(root, destination));
}
