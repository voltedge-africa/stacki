// Stands in for a publish's scripts and provider deploy: a test answers with a plain asynchronous function, and the
// publisher meets it as the effect it calls. A rejection is the step failing, as a command that exits badly does.
import { Effect } from 'effect';
import { vi } from 'vite-plus/test';
import commands from '#dist/electron/project/publishCommands.js';
import { problemOf } from '#dist/shared/properties/describedError.js';

function step(answer: () => Promise<void>) {
  return Effect.tryPromise({ try: answer, catch: (error: unknown) => new commands.PublishCommandFailure({ problem: problemOf(error) }) });
}

export function standInScripts(answer: () => Promise<void> = async () => undefined) {
  return vi.spyOn(commands, 'publishScripts').mockImplementation(() => step(answer));
}

/** A hosting that is ready, with the deploy answered by `answer` until `use` replaces it. */
export function standInHosting(answer: () => Promise<void> = async () => undefined) {
  let current = answer;
  vi.spyOn(commands, 'requireHostingReady').mockImplementation(() => Effect.void);
  vi.spyOn(commands, 'deployToHosting').mockImplementation(() => step(current));
  return {
    use: (next: () => Promise<void>): void => {
      current = next;
    },
  };
}
