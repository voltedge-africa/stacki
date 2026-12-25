import { record } from '../../shared/core/boundary';
import {
  discoveryList,
  discoveryIdentifier,
  discoveryLabel,
  DISCOVERY_LIMITS,
  type PublishAccount,
  type PublishProject,
} from '../../shared/properties/publishDiscovery';
import * as Effect from 'effect/Effect';
import { providerCommand, readReply, type ProviderFailure } from './publishDiscoveryCommand';

export const findVercelAccounts = Effect.fnUntraced(function* (root: string): Effect.fn.Return<readonly PublishAccount[], ProviderFailure> {
  const teams = yield* readVercelPages(root, '/v2/teams', 'teams', '');
  return yield* readReply(() =>
    teams.map((entry) => {
      const team = record(entry);
      return { id: discoveryIdentifier(team['id']), name: discoveryLabel(team['name']) };
    }),
  );
});

export const findVercelProjects = Effect.fnUntraced(function* (root: string, account: string): Effect.fn.Return<readonly PublishProject[], ProviderFailure> {
  const values = yield* readVercelPages(root, '/v9/projects', 'projects', account);
  return yield* readReply(() =>
    values.map((entry): PublishProject => {
      const value = record(entry);
      const organizationId = discoveryIdentifier(value['accountId']);
      if (organizationId !== account) {
        throw new Error('Vercel returned a project from a different account.');
      }
      return {
        name: discoveryLabel(value['name']),
        hosting: { provider: 'vercel', organizationId, projectId: discoveryIdentifier(value['id']) },
      };
    }),
  );
});

export const readVercelPages = Effect.fnUntraced(function* (
  root: string,
  endpoint: string,
  field: string,
  account: string,
): Effect.fn.Return<readonly unknown[], ProviderFailure> {
  const values: unknown[] = [];
  let cursor = '';
  for (let page = 0; page < DISCOVERY_LIMITS.pagesMax; page++) {
    const args = ['api', `${endpoint}?limit=100${cursor}`, '--method', 'GET', '--raw'];
    if (account) {
      args.push('--scope', account);
    }
    const answer = yield* providerCommand(root, 'vercel', args);
    const following = yield* readReply(() => takeVercelPage(answer, field, cursor, values));
    if (following === undefined) {
      return values;
    }
    cursor = following;
  }
  return yield* readReply((): never => {
    throw new Error('Vercel has too many entries to list. Use manual configuration.');
  });
});

// Adds one page's entries and answers the next page's cursor; undefined after the last.
function takeVercelPage(answer: unknown, field: string, cursor: string, values: unknown[]): string | undefined {
  const data = record(answer);
  values.push(...discoveryList(data[field]));
  discoveryList(values);
  const pagination = record(data['pagination']);
  const next = pagination['next'];
  // Vercel uses JSON null for the end cursor; keep it out of the application model.
  if (next === null || next === undefined) {
    return undefined;
  }
  if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < 0) {
    throw new Error('Invalid Vercel pagination cursor.');
  }
  const following = `&until=${next}`;
  if (following === cursor) {
    throw new Error('Vercel pagination did not advance.');
  }
  return following;
}
