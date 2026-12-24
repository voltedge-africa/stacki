// Goal: a page of a host's domain list that fails says why. The list is read a page at a time through the reply
// parsers, and a failure on the way must reach the caller with its own words.
// Method: the real host questions, with the provider CLI and the network standing in; no account or host is involved.
import assert from 'node:assert/strict';
import { test, vi, type TestContext } from 'vite-plus/test';
import { Effect } from 'effect';
import { HOST_QUESTIONS } from '#dist/electron/project/publishDestinationHost.js';
import command from '#dist/electron/project/publishDiscoveryCommand.js';
import { standInProviderCommand } from '../../helpers/providerStandIn.ts';

const pages = { provider: 'cloudflare', accountId: 'account', project: 'site', branch: 'main', directory: 'dist' } as const;
const vercel = { provider: 'vercel', organizationId: 'team', projectId: 'project' } as const;

function restoreAfter(context: TestContext): void {
  context.onTestFinished(() => {
    vi.restoreAllMocks();
  });
}

test('a Cloudflare Pages domains page that fails says so', async (context) => {
  restoreAfter(context);
  standInProviderCommand(async () => ({ type: 'oauth', token: 'token-0123456789' }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    String(input).includes('/domains?page=1') ? new Response('', { status: 500 }) : Response.json({ success: true, result: {} }),
  );
  const asked = HOST_QUESTIONS.pagesProject('/site', pages).pipe(Effect.mapError(command.providerError));
  await assert.rejects(Effect.runPromise(asked), { message: /Cloudflare could not list projects/ });
});

for (const [name, failure] of [
  ['an unusable reply', new Error('The domains page could not be read.')],
  ['a failed command', new command.DiscoveryCommandError('network', 'vercel')],
] as const) {
  test(`a Vercel domains page that is ${name} says so`, async (context) => {
    restoreAfter(context);
    standInProviderCommand(async (_root, _executable, argumentsList) => {
      if (argumentsList[1]?.includes('/domains')) {
        throw failure;
      }
      return {};
    });
    const asked = HOST_QUESTIONS.vercelProject('/site', vercel).pipe(Effect.mapError(command.providerError));
    await assert.rejects(Effect.runPromise(asked), { message: failure.message });
  });
}
