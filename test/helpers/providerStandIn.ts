// Stands in for the provider CLIs and for discovery in publishing tests: the answer is written as a plain async
// function, and the code under test meets it as the effect it calls.
import { Effect } from 'effect';
import { vi } from 'vite-plus/test';
import command from '#dist/electron/project/publishDiscoveryCommand.js';
import discovery from '#dist/electron/project/publishDiscovery.js';
import type { PublishDiscovery } from '#dist/shared/properties/publishDiscovery.js';

/** A thrown `DiscoveryCommandError` is the command's classified failure; anything else is an unusable reply. */
export function standInProviderCommand(answer: (root: string, executable: string, argumentsList: readonly string[]) => Promise<unknown>) {
  return vi.spyOn(command, 'providerCommand').mockImplementation((root: string, executable: string, argumentsList: readonly string[]) =>
    Effect.tryPromise({
      try: () => answer(root, executable, argumentsList),
      catch: (error: unknown) => (error instanceof command.DiscoveryCommandError ? error : new command.ProviderReplyFailure({ cause: error })),
    }),
  );
}

export function standInDiscovery(answer: () => Promise<PublishDiscovery>) {
  return vi.spyOn(discovery, 'publishingDiscovery').mockImplementation(() => Effect.promise(answer));
}
