import { publishCommitMessage } from '../publishing/publishAttribution';
import assert from 'node:assert/strict';
import { Effect } from 'effect';
import { studioGit, publishObject, type PublishGit } from '../publishing/publishGit';
import { studioRefused, studioResult, toResult, type StudioFailure } from '../publishing/publishFailure';
import type { PublishSource } from '../publishing/publishSource';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import type { PublishConnection } from '../../shared/publishConnection';

import type { PublishReceipt } from '../../shared/publishSource';
export type { PublishReceipt } from '../../shared/publishSource';

/** Fetch trees, overlay immutable captured blobs, then send only objects missing from the parent. */
export const pushPublish = Effect.fnUntraced(function* (
  source: PublishSource,
  expectedHead: string,
  connection: PublishConnection,
): Effect.fn.Return<PublishReceipt, StudioFailure> {
  assert(/^[a-f0-9]{40}$/.test(expectedHead), 'Publish parent is a validated commit');
  const git = { ...source.git, authorization: connection.token };
  const remote = `https://github.com/${connection.repository}.git`;
  const original = yield* fetchParent(git, remote, connection.branch, expectedHead);
  const tree = yield* overlaySource(git, source, expectedHead);
  if (tree === original) {
    return { sha: expectedHead, url: `https://github.com/${connection.repository}/commit/${expectedHead}` };
  }
  const committed = yield* studioGit(git, ['commit-tree', tree, '-p', expectedHead, '-m', publishCommitMessage(source.editor)]);
  const identifier = yield* studioResult(publishObject(committed));
  // The new commit is a child of the witnessed head. The lease prevents racing updates,
  // including rewinds, without ever replacing another editor's unseen commit.
  yield* studioGit(git, [
    'push',
    '--quiet',
    '--force-with-lease=refs/heads/' + connection.branch + ':' + expectedHead,
    remote,
    identifier + ':refs/heads/' + connection.branch,
  ]);
  return { sha: identifier, url: `https://github.com/${connection.repository}/commit/${identifier}` };
});

/** The Promise edge of `pushPublish`, for callers not yet converted. */
export function nativePublish(source: PublishSource, expectedHead: string, connection: PublishConnection): Promise<Result<PublishReceipt>> {
  return toResult(pushPublish(source, expectedHead, connection));
}

export const overlaySource = Effect.fnUntraced(function* (git: PublishGit, source: PublishSource, parent: string): Effect.fn.Return<string, StudioFailure> {
  assert(source.deleted.length <= 1000, 'Asset deletion manifest is bounded');
  yield* studioGit(git, ['read-tree', parent]);
  const entries = source.files.map((file) => `${file.mode} ${file.sha}\t${file.path}\0`);
  for (const file of source.deleted) {
    entries.push(`0 ${'0'.repeat(40)}\t${file}\0`);
  }
  yield* studioGit(git, ['update-index', '-z', '--index-info'], entries.join(''));
  const written = yield* studioGit(git, ['write-tree']);
  return yield* studioResult(publishObject(written));
});

/** The Promise edge of `overlaySource`, for callers not yet converted. */
export function overlayPublishSource(git: PublishGit, source: PublishSource, parent: string): Promise<Result<string>> {
  return toResult(overlaySource(git, source, parent));
}

const fetchParent = Effect.fnUntraced(function* (
  git: PublishGit,
  remote: string,
  branch: string,
  expectedHead: string,
): Effect.fn.Return<string, StudioFailure> {
  yield* studioGit(git, ['fetch', '--quiet', '--depth=1', '--filter=blob:none', '--no-tags', remote, 'refs/heads/' + branch]);
  const head = yield* studioGit(git, ['rev-parse', 'FETCH_HEAD']);
  if (head !== expectedHead) {
    // i18n-ignore: Studio server reply with a stable code, relayed as received.
    return yield* studioRefused({ code: 'github_changed', message: 'GitHub changed before publishing.' });
  }
  return yield* studioGit(git, ['rev-parse', expectedHead + '^{tree}']);
});
