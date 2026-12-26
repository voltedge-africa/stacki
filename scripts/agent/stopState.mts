// The stop hook's memory for one agent session in one checkout: whether the
// session has already been told about the finish check's findings. The finish
// check informs, it does not hold an agent back (the owner's ruling of
// 2026-12-24): agents sharing a checkout were refused three times over files
// another agent was still editing. So a failing check continues the session
// once with the report, and the next stop goes through whatever the check
// finds then. Letting a stop through forgets the mark, so a later turn of the
// same session is told again about what it leaves behind.
//
// The mark is a file inside the git directory: per clone and per worktree,
// never tracked, never seen by tools that walk the working tree.

import fs from 'node:fs';
import path from 'node:path';
import { assert } from '../policy/assert.mts';
import { runChild } from '../policy/child.mts';

export type StopState = 'not-informed' | 'informed';

export type StopDecision =
  // Continue the session once, carrying the findings.
  | { readonly kind: 'inform' }
  // Let the stop through: the session was told already.
  | { readonly kind: 'release' };

const STATE_DIRECTORY = 'webstudio-agent';
const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

// Pure: what to do with a stop whose check found something, given the stored state.
export function decideStop(state: StopState): StopDecision {
  switch (state) {
    case 'not-informed':
      return { kind: 'inform' };
    case 'informed':
      return { kind: 'release' };
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

export function readStopState(root: string, sessionId: string): StopState {
  return fs.existsSync(stateFile(root, sessionId)) ? 'informed' : 'not-informed';
}

export function markInformed(root: string, sessionId: string): void {
  const file = stateFile(root, sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  // Paired with readStopState: a mark that does not read back would inform on every stop.
  assert(readStopState(root, sessionId) === 'informed', 'markInformed: the mark did not persist');
}

export function clearStopState(root: string, sessionId: string): void {
  fs.rmSync(stateFile(root, sessionId), { force: true });
}

function stateFile(root: string, sessionId: string): string {
  assert(SESSION_ID.test(sessionId), 'stop-state: session id is a safe file name');
  const gitDirectory = runChild('git', ['rev-parse', '--absolute-git-dir'], { cwd: root });
  assert(gitDirectory.status === 0, `stop-state: not a git repository: ${gitDirectory.stderr}`);
  return path.join(gitDirectory.stdout.trim(), STATE_DIRECTORY, `informed-${sessionId}`);
}
