import { mkdir, rm } from 'node:fs/promises';
import { isStudioLocalPath } from '../../../vendor/webstudio/shared/properties/studioLocal';
import path from 'node:path';
import { Effect } from 'effect';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import { parsePublishConnection } from '../../shared/publishConnection';
import { studioGit, publishObject, type PublishGit } from './publishGit';
import { treeFiles } from './publishSource';
import { requireDisk } from './publishInventory';
import { attempt, studioRefused, studioResult, thenCleanUp, toResult, type StudioFailure } from './publishFailure';
import { described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';

/** Git writes its download to disk; neither the Worker nor Node buffers a repository archive. */
export function restorePublishRepository(root: string, input: unknown): Promise<Result<string>> {
  return toResult(restoreRepository(root, input));
}

const restoreRepository = Effect.fnUntraced(function* (root: string, input: unknown): Effect.fn.Return<string, StudioFailure> {
  const connection = yield* studioResult(parsePublishConnection(input));
  if (typeof input !== 'object' || input === null || !('sha' in input) || typeof input.sha !== 'string') {
    return yield* studioRefused({ code: 'baseline', ...described('publish.studio.error.baselineMissing') });
  }
  const baseline = yield* studioResult(publishObject(input.sha));
  const directory = path.join(root, '.webstudio/studio/state/bootstrap.git');
  yield* attempt(() => mkdir(directory, { recursive: true, mode: 0o700 }));
  const git = { root, directory, authorization: connection.token };
  // The download is removed however the checkout ends; a removal that fails is the answer, as it always was.
  return yield* thenCleanUp(
    restoreCheckout(git, connection.repository, baseline),
    attempt(() => rm(directory, { recursive: true, force: true })),
  );
});

const restoreCheckout = Effect.fnUntraced(function* (git: PublishGit, repository: string, baseline: string): Effect.fn.Return<string, StudioFailure> {
  yield* studioGit(git, ['init', '--bare', git.directory]);
  yield* studioGit(git, ['fetch', '--quiet', '--depth=1', '--no-tags', `https://github.com/${repository}.git`, baseline]);
  const files = yield* treeFiles(git, baseline, { symbolicLinks: 'skip' });
  if (files.some((file) => isStudioLocalPath(file.path.toLowerCase()))) {
    return yield* studioRefused({ code: 'path', ...described('publish.studio.error.runtimeState') });
  }
  const bytes = files.reduce((total, file) => total + file.size, 0);
  yield* requireDisk(git.root, bytes);
  yield* studioGit(git, ['read-tree', baseline]);
  // Agent configuration can contain links unrelated to the site. Preserve them in
  // the baseline, but only materialize validated regular files in the runtime.
  const paths = files.map((file) => file.path + '\0').join('');
  yield* studioGit(git, ['checkout-index', '--stdin', '-z'], paths);
  return baseline;
});
