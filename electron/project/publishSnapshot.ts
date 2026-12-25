import { symlink, realpath, mkdir } from 'node:fs/promises';
import path from 'node:path';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { err, type Result } from '../../shared/core/result';
import { runToResult } from '../lib/processRunner';
import { publishTreeCheck } from './publishSize';
import {
  createPublishTemporary,
  releasePublishTemporary,
  publishTemporaryFolder,
  PUBLISH_TEMPORARY_SEAMS,
  type PublishTemporarySeams,
} from './publishTemporary';
import {
  parsePublishObject,
  publishFilesystemFailure,
  publishGit,
  publishHead,
  stepFailure,
  stepResult,
  PublishGitFailure,
  PublishGitOutputFailure,
  type PublishStepFailure,
} from './publishGitCommand';
import type { PublishRecordsFailure } from './publishRecords';

export interface PublishSource {
  readonly tree: string;
  readonly head: string | undefined;
  readonly index: string;
  readonly temporary: string;
}

export interface PublishSnapshot extends PublishSource {
  readonly root: string;
}

/** What a capture of the files can fail with. Each carries the value a `Result` caller answers with. */
export type PublishCaptureFailure = PublishStepFailure | PublishGitFailure | PublishGitOutputFailure | PublishRecordsFailure;

/** The files as they are now, in a private index that lasts as long as the scope. */
export function publishSource(
  root: string,
  seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS,
): Effect.Effect<PublishSource, PublishCaptureFailure, Scope.Scope> {
  return publishTemporaryFolder(seams).pipe(
    Effect.mapError((failure) => stepFailure(failure.problem)),
    Effect.flatMap((temporary) => captureSource(root, temporary)),
  );
}

/** The same files checked out beside the index, for a build to run on. */
export function publishSnapshot(
  root: string,
  seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS,
): Effect.Effect<PublishSnapshot, PublishCaptureFailure, Scope.Scope> {
  return publishSource(root, seams).pipe(Effect.flatMap((source) => materializeSource(root, source)));
}

/** The tree of the files as they are now. A directory that will not go yet is swept later and does not fail the read. */
export const publishedSourceTree = Effect.fnUntraced(function* (root: string): Effect.fn.Return<string, PublishCaptureFailure> {
  return yield* Effect.scoped(publishSource(root).pipe(Effect.map((source) => source.tree)));
});

export const publishTreeOf = Effect.fnUntraced(function* (root: string, index: string): Effect.fn.Return<string, PublishStepFailure | PublishGitFailure> {
  const options = { env: { ...process.env, GIT_INDEX_FILE: index }, timeout: 600_000 };
  // A private index captures tracked and unignored files without disturbing staged changes.
  yield* publishGit(root, ['add', '--all', '--', '.'], options);
  const tree = yield* publishGit(root, ['write-tree'], options);
  return yield* stepResult(parsePublishObject(tree.trim()));
});

const captureSource = Effect.fnUntraced(function* (root: string, temporary: string): Effect.fn.Return<PublishSource, PublishCaptureFailure> {
  const index = path.join(temporary, 'index');
  const head = yield* publishHead(root);
  yield* publishGit(root, ['read-tree', head ?? '--empty'], { env: { ...process.env, GIT_INDEX_FILE: index } });
  const tree = yield* publishTreeOf(root, index);
  yield* publishTreeCheck(root, tree);
  return { tree, head, index, temporary };
});

const materializeSource = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
): Effect.fn.Return<PublishSnapshot, PublishStepFailure | PublishGitFailure> {
  const snapshot = path.join(source.temporary, 'site');
  yield* filesystem(() => mkdir(snapshot));
  yield* publishGit(root, ['checkout-index', '--all', `--prefix=${snapshot}${path.sep}`], {
    env: { ...process.env, GIT_INDEX_FILE: source.index },
  });
  const dependencies = yield* filesystem(() => realpath(path.join(root, 'node_modules')));
  yield* filesystem(() => symlink(dependencies, path.join(snapshot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir'));
  return { ...source, root: snapshot };
});

// A stop waits for these: an abandoned one could make its folder or link while the publish directory is being removed.
function filesystem<Value>(work: () => Promise<Value>): Effect.Effect<Value, PublishStepFailure> {
  return Effect.tryPromise({ try: work, catch: (error: unknown) => error }).pipe(
    Effect.catch((error) => stepResult<Value>(publishFilesystemFailure(error))),
    Effect.uninterruptible,
  );
}

// The Promise edges, for callers not yet converted. A directory they answer with is the caller's to remove.

export async function readPublishTree(root: string): Promise<Result<string>> {
  const result = await runToResult(publishedSourceTree(root));
  return result.ok ? result : err(result.error.problem);
}

export function createPublishSource(root: string): Promise<Result<PublishSource>> {
  return ownedDirectory((temporary) => captureSource(root, temporary));
}

export function createPublishSnapshot(root: string): Promise<Result<PublishSnapshot>> {
  return ownedDirectory((temporary) => captureSource(root, temporary).pipe(Effect.flatMap((source) => materializeSource(root, source))));
}

export async function publishTree(root: string, index: string): Promise<Result<string>> {
  const result = await runToResult(publishTreeOf(root, index));
  return result.ok ? result : err(result.error.problem);
}

// Ownership transfers only on success; failures, including assertions, still remove the directory.
async function ownedDirectory<Value>(work: (temporary: string) => Effect.Effect<Value, PublishCaptureFailure>): Promise<Result<Value>> {
  const temporary = await createPublishTemporary();
  if (!temporary.ok) {
    return temporary;
  }
  let retained = false;
  try {
    const result = await runToResult(work(temporary.value));
    retained = result.ok;
    return result.ok ? result : err(result.error.problem);
  } finally {
    if (!retained) {
      await releasePublishTemporary(temporary.value);
    }
  }
}
