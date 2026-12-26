// Hooks for Claude Code and Codex, which share one protocol shape: a JSON
// payload on stdin, a decision on stdout or exit code 2 with feedback on
// stderr. Configured in .claude/settings.json and .codex/hooks.json:
//
//   node scripts/agent/claude.mts pre-tool|post-tool|stop
//   node scripts/agent/codex.mts pre-tool|post-tool|stop
//
// pre-tool   refuses commands that skip the gates or copy the whole checkout,
//            and edits inside .git (core.mts). Every other edit is allowed.
// post-tool  formats and checks the files the edit touched, and reports what
//            it finds (checks.mts).
// stop       checks everything changed since HEAD (no test runner starts). It
//            informs, it does not block: findings continue the session once
//            with the report, and the next stop goes through (stopState.mts).
//
// Each event runs against the checkout the session works in, found from the
// payload's cwd (sessionRoot.mts), so a session in a git worktree is checked
// in that worktree even when the harness started this script from another.
//
// A payload this script cannot parse fails loudly (exit 2): a silent pass
// would turn a harness upgrade into a gate that quietly checks nothing.

import fs from 'node:fs';
import { assert } from '../policy/assert.mts';
import { checkChanged, checkFiles, repositoryRoot, type CheckOutcome } from '../policy/checks.mts';
import { POLICY_LIMITS } from '../policy/limits.mts';
import { parseHookPayload, type HookPayload } from './payload.mts';
import { commandVerdict, pathVerdict, patchPaths, repositoryPath, type Verdict } from './core.mts';
import { sessionRoot } from './sessionRoot.mts';
import { clearStopState, decideStop, markInformed, readStopState } from './stopState.mts';

const EVENTS = ['pre-tool', 'post-tool', 'stop'] as const;

// The exit code both harnesses read as "blocked; show stderr to the model".
const EXIT_FEEDBACK = 2;

// Worded as information: an agent that shares the checkout sees findings in
// files another agent is editing, and those are not its to fix.
const STOP_HEADING =
  'The repository checks found the findings below. Fix the ones in files you changed. ' +
  'Findings in files you did not touch are not yours to fix: mention them in your reply and finish. ' +
  'This report comes once; your next stop goes through.';

// Runs one hook event. Claude Code and Codex read the same protocol, so the
// entry points claude.mts and codex.mts only keep the configured commands short.
export function runHook(argumentsList: readonly string[]): number {
  const event = EVENTS.find((candidate) => candidate === argumentsList[0]);
  assert(event !== undefined, 'hook: event must be pre-tool, post-tool, or stop');
  const raw = fs.readFileSync(0, 'utf8');
  const parsed = parseHookPayload(raw, event);
  if (!parsed.ok) {
    process.stderr.write(`webstudio hook: ${parsed.error}\n`);
    return EXIT_FEEDBACK;
  }
  // Every event judges the session's own checkout: the edits it makes, the
  // commands it runs, and at its finish the files it changed since that
  // checkout's HEAD (sessionRoot.mts says why the script's own place is wrong).
  const resolved = sessionRoot(parsed.value.cwd, repositoryRoot());
  if (resolved.kind === 'fallback') {
    process.stderr.write(`webstudio hook: checking ${resolved.root}, the hook's own checkout, because ${resolved.reason}.\n`);
  }
  const root = resolved.root;
  switch (event) {
    case 'pre-tool':
      return preTool(root, parsed.value);
    case 'post-tool':
      return postTool(root, parsed.value);
    case 'stop':
      return stop(root, parsed.value);
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

function preTool(root: string, payload: HookPayload): number {
  const verdict = toolVerdict(root, payload);
  if (verdict.kind === 'allow') {
    return 0;
  }
  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: verdict.reason,
    },
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
  return 0;
}

// The first refusal across what the call runs and what it edits, or allow.
function toolVerdict(root: string, payload: HookPayload): Verdict {
  const verdicts: Verdict[] = [];
  if (payload.command !== undefined) {
    verdicts.push(commandVerdict(payload.command, root, payload.cwd ?? root));
  }
  for (const file of editedFiles(root, payload)) {
    verdicts.push(pathVerdict(file));
  }
  return verdicts.find((verdict) => verdict.kind === 'deny') ?? { kind: 'allow' };
}

function postTool(root: string, payload: HookPayload): number {
  const files = editedFiles(root, payload);
  if (files.length === 0) {
    return 0;
  }
  // Studio's check waits for the finish (checkChanged), which runs it on every changed file.
  return report(checkFiles(root, files, { format: 'write' }), 'The edit left findings:');
}

function stop(root: string, payload: HookPayload): number {
  const outcome = checkChanged(root);
  if (outcome.kind === 'pass') {
    clearStopState(root, payload.sessionId);
    return 0;
  }
  const decision = decideStop(readStopState(root, payload.sessionId));
  switch (decision.kind) {
    case 'inform':
      markInformed(root, payload.sessionId);
      return report(outcome, STOP_HEADING);
    case 'release': {
      // Told once already: let the session end, forget the mark so a later turn is told
      // again, and leave the human a line saying the checks still find something.
      clearStopState(root, payload.sessionId);
      const message = 'webstudio: finished with findings the agent was shown; `bun run check:changed` lists them. CI fails until they are fixed.';
      process.stdout.write(`${JSON.stringify({ systemMessage: message })}\n`);
      return 0;
    }
    default: {
      const unreachable: never = decision;
      return unreachable;
    }
  }
}

function report(outcome: CheckOutcome, heading: string): number {
  if (outcome.kind === 'pass') {
    return 0;
  }
  const text = `${heading}\n\n${outcome.report}`;
  const limit = POLICY_LIMITS.feedbackCharsMax;
  const shown = text.length <= limit ? text : `${text.slice(0, limit)}\n… (truncated)`;
  process.stderr.write(`${shown}\n`);
  return EXIT_FEEDBACK;
}

// Repository-relative paths of the files a tool call writes.
function editedFiles(root: string, payload: HookPayload): readonly string[] {
  const candidates = [...payload.paths, ...patchPaths(payload.toolInput)];
  const files = candidates.map((file) => repositoryPath(root, payload.cwd ?? root, file)).filter((file) => file !== undefined);
  return [...new Set(files)];
}
