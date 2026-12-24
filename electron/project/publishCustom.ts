// A custom host on Desktop and Studio's server: the package.json scripts a deploy script is chosen from, and
// whether the chosen one is still there, asked before anything is built or pushed.
import { PLATFORM_LIMITS } from '../../shared/core/limits';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Data, Effect } from 'effect';
import { runToResult } from '../lib/processRunner';
import { err, ok, type Result } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { packageScriptNames } from '../../shared/properties/publishDeployLink';

// The site's own file, read whole: only the platform's string ceiling bounds it.
const PACKAGE_BYTES_MAX = PLATFORM_LIMITS.stringUnitsMax;

/** The script a deploy names is not in package.json any more. */
export class DeployScriptMissing extends Data.TaggedError('DeployScriptMissing')<{ readonly problem: Described }> {}

/** The scripts to choose from. A missing, unreadable or oversized package.json offers none. */
export function packageScripts(root: string): Effect.Effect<readonly string[]> {
  const file = path.join(root, 'package.json');
  return Effect.tryPromise(async () => ((await stat(file)).size > PACKAGE_BYTES_MAX ? [] : packageScriptNames(await readFile(file, 'utf8')))).pipe(
    Effect.orElseSucceed((): readonly string[] => []),
  );
}

export const requireDeployScript = Effect.fnUntraced(function* (root: string, script: string): Effect.fn.Return<void, DeployScriptMissing> {
  const scripts = yield* packageScripts(root);
  if (!scripts.includes(script)) {
    return yield* new DeployScriptMissing({ problem: described('publish.custom.script.missing', { script }) });
  }
});

// The Promise edges, for callers not yet converted.

export function readPackageScripts(root: string): Promise<readonly string[]> {
  return Effect.runPromise(packageScripts(root));
}

export async function checkDeployScript(root: string, script: string): Promise<Result<undefined, Described>> {
  const result = await runToResult(requireDeployScript(root, script));
  return result.ok ? ok(undefined) : err(result.error.problem);
}
