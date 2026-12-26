// Pi coding-agent extension: the repository policy for Pi, the same rules the
// Claude Code and Codex hooks enforce (scripts/agent/hook.mts), from the same
// functions. Pi loads project extensions after the project is trusted.
//
// tool_call            refuses gate-skipping commands and edits inside .git
// tool_result          formats and checks each file a write or edit touched
// agent_before_settle  checks every changed file; findings continue the run once
//                      with the report, and the next settle goes through
//
// Each event judges the checkout the session works in, from the context's cwd
// (scripts/agent/sessionRoot.mts), as the Claude Code and Codex hooks do.
//
// Pi's event payloads come from outside this repository, so they are read as
// unknown and parsed field by field (AGENTS.md §2). The Pi package is not a
// dependency: the few API members used are declared structurally below.

import path from 'node:path';
import { commandVerdict, pathVerdict, repositoryPath, type Verdict } from '../../../scripts/agent/core.mts';
import { field } from '../../../scripts/agent/payload.mts';
import { sessionRoot } from '../../../scripts/agent/sessionRoot.mts';
import { checkChanged, checkFiles, repositoryRoot } from '../../../scripts/policy/checks.mts';
import { POLICY_LIMITS } from '../../../scripts/policy/limits.mts';

interface PiContext {
  readonly cwd: string;
  readonly ui: {
    notify(message: string, type?: 'info' | 'warning' | 'error'): void;
  };
}

interface PiApi {
  on(event: string, handler: (event: unknown, context: PiContext) => unknown): unknown;
}

const COMMAND_TOOLS = new Set(['bash', 'powershell']);
const EDIT_TOOLS = new Set(['edit', 'write']);
// The same wording as the Claude Code and Codex stop hook (scripts/agent/hook.mts).
const SETTLE_HEADING =
  'The repository checks found the findings below. Fix the ones in files you changed. ' +
  'Findings in files you did not touch are not yours to fix: mention them in your reply and finish. ' +
  'This report comes once; your next stop goes through.';

export default function webstudioPolicy(pi: PiApi): void {
  // One extension instance serves one Pi session, so the session's memory of having been told is a local.
  let informed = false;

  pi.on('tool_call', (event, context) => {
    const verdict = toolVerdict(checkoutOf(context), event, context.cwd);
    if (verdict.kind === 'allow') {
      return undefined;
    }
    return { block: true, reason: verdict.reason };
  });

  pi.on('tool_result', (event, context) => {
    const root = checkoutOf(context);
    const file = editedFile(root, event, context.cwd);
    if (file === undefined) {
      return undefined;
    }
    const outcome = checkFiles(root, [file], { format: 'write' });
    if (outcome.kind === 'pass') {
      return undefined;
    }
    const existing: unknown = Reflect.get(asObject(event), 'content');
    const content: readonly unknown[] = Array.isArray(existing) ? existing : [];
    const text = truncate(`The edit left findings:\n\n${outcome.report}`);
    return { content: [...content, { type: 'text', text }], isError: true };
  });

  pi.on('agent_before_settle', (event, context) => {
    const outcome = checkChanged(checkoutOf(context));
    if (outcome.kind === 'pass') {
      informed = false;
      return undefined;
    }
    if (informed) {
      // Told once already: let the run settle, and tell a later turn again.
      informed = false;
      context.ui.notify('webstudio: finished with findings the agent was shown; `bun run check:changed` lists them.', 'warning');
      return undefined;
    }
    informed = true;
    const existing: unknown = Reflect.get(asObject(event), 'entries');
    const entries: readonly unknown[] = Array.isArray(existing) ? existing : [];
    const message = {
      type: 'custom_message',
      customType: 'webstudio-policy',
      content: truncate(`${SETTLE_HEADING}\n\n${outcome.report}`),
      display: true,
    };
    return { entries: [...entries, message], continue: true };
  });
}

// The checkout the session works in. A cwd that is not one of this repository's checkouts falls back
// to the extension's own, the checkout Pi loaded it from, and says so.
function checkoutOf(context: PiContext): string {
  const resolved = sessionRoot(context.cwd, repositoryRoot());
  if (resolved.kind === 'fallback') {
    context.ui.notify(`webstudio: checking ${resolved.root}, the extension's own checkout, because ${resolved.reason}.`, 'warning');
  }
  return resolved.root;
}

function toolVerdict(root: string, event: unknown, cwd: string): Verdict {
  const toolName = field(event, 'toolName') ?? '';
  const input: unknown = Reflect.get(asObject(event), 'input');
  if (COMMAND_TOOLS.has(toolName)) {
    const command = field(input, 'command');
    return command === undefined ? { kind: 'allow' } : commandVerdict(command, root, path.resolve(cwd));
  }
  const file = editedFile(root, event, cwd);
  return file === undefined ? { kind: 'allow' } : pathVerdict(file);
}

function editedFile(root: string, event: unknown, cwd: string): string | undefined {
  const toolName = field(event, 'toolName') ?? '';
  if (!EDIT_TOOLS.has(toolName)) {
    return undefined;
  }
  const target = field(Reflect.get(asObject(event), 'input'), 'path');
  if (target === undefined) {
    return undefined;
  }
  return repositoryPath(root, path.resolve(cwd), target);
}

function asObject(value: unknown): object {
  return typeof value === 'object' && value !== null ? value : {};
}

function truncate(text: string): string {
  const limit = POLICY_LIMITS.feedbackCharsMax;
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (truncated)`;
}
