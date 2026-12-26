import { gitDraftHeaders } from '../history/gitWorkspaceStorage';
import { boundedText } from '../updates/catalog';
import { parsePublishConnection } from '../../shared/publishConnection';
import type { IncomingChanges } from './github';
import { record, string, sourcePath } from '../../shared/validation';
import { Data, Effect } from 'effect';
import { runOrThrow } from '../../../vendor/webstudio/electron/lib/processRunner';

/** Studio's server refused, did not answer, or answered with something unusable. `cause` is what a caller is thrown. */
export class StudioServerFailure extends Data.TaggedError('StudioServerFailure')<{ readonly cause: unknown }> {}

function thrown<Value>(effect: Effect.Effect<Value, StudioServerFailure>): Promise<Value> {
  return runOrThrow(effect, (failure) => (failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause))));
}

function reply<Value>(read: () => Value): Effect.Effect<Value, StudioServerFailure> {
  return Effect.try({ try: read, catch: (cause: unknown) => new StudioServerFailure({ cause }) });
}

export class RemoteRepository {
  constructor(
    readonly backend: string,
    readonly token: string,
    readonly root?: string,
  ) {}
  incoming(base: string): Promise<IncomingChanges> {
    return thrown(this.call('/incoming', { base }).pipe(Effect.flatMap((result) => reply(() => parseIncoming(result)))));
  }
  acceptBase(sha: string): Promise<void> {
    return thrown(this.call('/base', { sha }).pipe(Effect.asVoid));
  }
  reviewConnection() {
    return thrown(this.call('/review-connection', {}).pipe(Effect.flatMap((result) => reply(() => parsePublishConnection(result)))));
  }
  publishConnection() {
    return thrown(this.call('/publish-connection', {}).pipe(Effect.flatMap((result) => reply(() => parsePublishConnection(result)))));
  }
  private call(route: string, body: unknown): Effect.Effect<Record<string, unknown>, StudioServerFailure> {
    return Effect.tryPromise({
      try: async (interrupted) => {
        const response = await fetch(this.backend + '/studio/internal' + route, {
          method: 'POST',
          headers: {
            ...(this.root ? await gitDraftHeaders(this.root) : {}),
            'Content-Type': 'application/json',
            'x-studio-token': this.token,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any([interrupted, AbortSignal.timeout(180_000)]),
        });
        const input: unknown = route === '/incoming' ? await response.json() : JSON.parse(await boundedText(new Response(response.body), 16_384));
        const result = record(input);
        if (!response.ok) {
          throw new Error(string(result['error'] ?? 'GitHub request failed'));
        }
        return result;
      },
      catch: (cause: unknown) => new StudioServerFailure({ cause }),
    });
  }
}

function parseIncoming(result: Record<string, unknown>): IncomingChanges {
  const files = result['files'];
  if (!Array.isArray(files) || files.length > 100_000) {
    throw new Error('Invalid GitHub changes');
  }
  return {
    sha: string(result['sha'], 64),
    files: files.map((value) => {
      const item = record(value);
      return {
        file: sourcePath(item['file']),
        before: item['before'] === null ? null : string(item['before']),
        after: item['after'] === null ? null : string(item['after']),
      };
    }),
  };
}
