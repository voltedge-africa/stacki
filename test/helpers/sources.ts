// Goal: one spelling for every repository file a test names, so the layout
// tool (scripts/move/moveSources.mts) can follow a file when it moves.
// Method: a test writes a repository-relative path as one string —
// repoPath('src/editor/pageEdits.ts'), never path pieces or `../`.
// (The esbuild stubbing helpers that lived here went with their last user, the
// hand-run app gestures, on 2026-12-24.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The absolute path of a repository-relative path written with `/`. */
export function repoPath(relative: string): string {
  // A JavaScript caller can still pass anything; the check stays for it.
  const given: unknown = relative;
  if (typeof given !== 'string' || relative.length === 0) {
    throw new Error('repoPath: expected a repository-relative path');
  }
  if (relative.startsWith('/') || relative.split('/').includes('..')) {
    throw new Error(`repoPath: ${relative} must stay inside the repository`);
  }
  return path.join(ROOT, ...relative.split('/'));
}
