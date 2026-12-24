// The git runner lib/nodeTools.ts provides (over a PATH it repairs for the packaged
// app), as the git modules here take it. One home: gitSnapshot, gitBranches,
// gitHistory, previewWorktree and contentConfig all shell out through it.

export interface GitResult {
  readonly stdout: string;
  readonly stderr?: string;
}

/**
 * What a caller may ask of one git run: a longer wait (a commit's hooks, a push), or room for output whose size the
 * caller already knows (a file's blob, sized by ls-tree). Everything else is the runner's decision.
 */
export interface GitRunOptions {
  readonly timeout?: number;
  readonly maxBuffer?: number;
}

export type Git = (projectPath: string, args: readonly string[], options?: GitRunOptions) => Promise<GitResult>;

// The readers of git's words live beside the explanations built on them, in a layer publishing may import too.
export { gitErrorDetail, gitErrorFull } from '../lib/gitFailure';
