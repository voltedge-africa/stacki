// The line the server's log gets each time it starts an agent's program (Claude's or Codex's adapter, `agy acp`,
// `opencode acp`): which agent, and the program's process id.
//
// Why a line in the log: an agent's program and what it starts are the person's own tools, whose memory is not Webstudio's
// to change, so a measurement counts them apart from the app (docs/plans/thin-client.md, "Agent programs"), and it has
// to know which processes they are. The site's dev server is told apart by a variable in its environment; an agent's
// environment must hold no variable of Webstudio's (agentHost.ts, `adapterEnvironment`), so the server says it here.
// scripts/reports/resource/appProcesses.mts reads the same line with its own pattern; a suite holds the two equal.

const LINE = /^\[ai\] agent program started: agent=([a-z]+) pid=(\d+)$/;

export interface AgentProgramStart {
  readonly agent: string;
  readonly pid: number;
}

export function formatAgentProgramLine(start: AgentProgramStart): string {
  return `[ai] agent program started: agent=${start.agent} pid=${String(start.pid)}`;
}

/** The start a log line tells of; undefined for any other line. */
export function parseAgentProgramLine(line: string): AgentProgramStart | undefined {
  const found = LINE.exec(line);
  if (found === null) {
    return undefined;
  }
  const [, agent, pid] = found;
  return agent === undefined || pid === undefined ? undefined : { agent, pid: Number(pid) };
}
