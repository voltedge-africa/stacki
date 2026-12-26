// Goal: the resource report measures what it says it measures. Which processes count as the app's is decided by who
// started them and never by a name; the site's own programs and what a person runs in a terminal are left out and
// listed; proportional memory is summed over exactly the counted ones; and a figure passes only when it is under
// its limit, so a missed limit, an equal one and an unmeasured one all fail the report.
// Method: a `/proc` of the suite's own making (a folder of stat, cmdline, environ and smaps_rollup files) holding
// an app with every kind of process the rules speak of, beside processes that are nobody's. The limits are judged
// on made-up figures. The sites the report opens are generated twice and compared. No app is started and no display
// is needed: the run itself is `node scripts/reports/resourceReport.mts`, which the release preflight runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { SITE_PROGRAM_VARIABLE as SERVER_SITE_VARIABLE } from '#dist/electron/lib/nodeTools.js';
import { formatAgentProgramLine, parseAgentProgramLine } from '#dist/shared/properties/ai/agentProgramLine.js';
import { formatFirstFrameLine, formatReadyLine, isFirstFrameLine } from '../../../desktop/bridge/launchProtocol.ts';
import { SERVER_MARK_VARIABLE as BRIDGE_MARK_VARIABLE } from '../../../desktop/bridge/processes.ts';
import { LARGE_SITE, REFERENCE_SITE, writeSite } from '../../../scripts/reports/resource/fixtureSite.mts';
import { allKept, formatVerdicts, judge, megabytesOf, OWNER_LIMITS, type Measurements } from '../../../scripts/reports/resource/resourceLimits.mts';
import {
  AGENT_PROGRAM_LINE,
  agentProgramPids,
  appProcesses,
  measureApp,
  parsePss,
  parseStat,
  readProcessTable,
  SERVER_MARK_VARIABLE,
  SITE_PROGRAM_VARIABLE,
  type AppIdentity,
} from '../../../scripts/reports/resource/appProcesses.mts';
import { repoPath } from '../../helpers/sources.ts';

const MARK = '0123456789abcdef0123456789abcdef';
const DATA_FOLDER = '/home/person/.config/Webstudio';

interface FakeProcess {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  readonly session?: number;
  readonly terminal?: number;
  readonly name: string;
  readonly args?: readonly string[];
  /** `unreadable` is another user's process, or one that dropped its privileges: its environment cannot be read. */
  readonly environment?: readonly string[] | 'unreadable';
  readonly pssKilobytes?: number;
}

function temporaryFolder(): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-resource-report-'));
  onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Writes a `/proc` holding these processes and returns its folder. */
function fakeProc(processes: readonly FakeProcess[]): string {
  const root = temporaryFolder();
  for (const each of processes) {
    const folder = path.join(root, String(each.pid));
    fs.mkdirSync(folder);
    // The kernel's order: pid, the name in brackets, state, parent, group, session, terminal, and what follows.
    fs.writeFileSync(
      path.join(folder, 'stat'),
      `${each.pid} (${each.name}) S ${each.parent} ${each.group} ${each.session ?? each.group} ${each.terminal ?? 0} -1 4194560 0 0\n`,
    );
    fs.writeFileSync(path.join(folder, 'cmdline'), [each.name, ...(each.args ?? [])].map((entry) => `${entry}\0`).join(''));
    if (each.environment !== 'unreadable') {
      fs.writeFileSync(path.join(folder, 'environ'), (each.environment ?? ['HOME=/home/person']).map((entry) => `${entry}\0`).join(''));
    }
    if (each.pssKilobytes !== undefined) {
      fs.writeFileSync(
        path.join(folder, 'smaps_rollup'),
        `00400000-7ffd [rollup]\nRss:  ${each.pssKilobytes * 2} kB\nPss:  ${String(each.pssKilobytes).padStart(15)} kB\nPss_Dirty: 1 kB\n`,
      );
    }
  }
  // What a real /proc also holds, and is not a process.
  fs.mkdirSync(path.join(root, 'sys'));
  fs.writeFileSync(path.join(root, 'uptime'), '1 1\n');
  return root;
}

const marked = [`${SERVER_MARK_VARIABLE}=${MARK}`, 'HOME=/home/person'];
const site = [...marked, `${SITE_PROGRAM_VARIABLE}=astro`];
const APP: AppIdentity = { serverPid: 200, shellPid: 100, mark: MARK, dataFolder: DATA_FOLDER };

const PROCESSES: readonly FakeProcess[] = [
  // The window: Neutralino and the webview's own processes, in the shell's group.
  { pid: 100, parent: 1, group: 100, name: 'webstudio', pssKilobytes: 60_000 },
  { pid: 101, parent: 100, group: 100, name: 'WebKitWebProces', pssKilobytes: 90_000 },
  { pid: 102, parent: 100, group: 100, name: 'WebKitNetworkPr', pssKilobytes: 16_000 },
  // The server and a helper it forked, in the server's group.
  { pid: 200, parent: 1, group: 200, name: 'node', environment: marked, pssKilobytes: 50_000 },
  { pid: 201, parent: 200, group: 200, name: 'node', args: ['codeIntelChild.js'], environment: marked, pssKilobytes: 30_000 },
  // What the server started in a group of its own: a hidden browser, whose own child cleared its environment.
  { pid: 300, parent: 200, group: 300, name: 'chrome', environment: marked, pssKilobytes: 40_000 },
  { pid: 301, parent: 300, group: 300, name: 'chrome', args: ['--type=zygote'], environment: 'unreadable', pssKilobytes: 5_000 },
  // The site's dev server and what it started: the site's memory, not the editor's, whatever they are called.
  { pid: 400, parent: 200, group: 400, name: 'node', args: ['astro.mjs', 'dev'], environment: site, pssKilobytes: 300_000 },
  { pid: 401, parent: 400, group: 400, name: 'esbuild', environment: site, pssKilobytes: 20_000 },
  // A terminal: its shell is the terminal's, what a person runs in it is theirs.
  { pid: 500, parent: 200, group: 500, session: 500, terminal: 34_816, name: 'zsh', environment: marked, pssKilobytes: 4_000 },
  { pid: 501, parent: 500, group: 501, session: 500, terminal: 34_816, name: 'node', args: ['build.js'], environment: marked, pssKilobytes: 150_000 },
  // The guard waits to start the launcher for this data folder; it is in neither group and carries no mark.
  {
    pid: 600,
    parent: 1,
    group: 600,
    name: 'xargs',
    args: ['node', 'launcher.mjs', '--app-folder=/opt/webstudio', `--data-folder=${DATA_FOLDER}`, '--after-server'],
    pssKilobytes: 200,
  },
  // Nobody's: a program of the same names, another Webstudio's guard and server, and one whose memory cannot be read.
  { pid: 700, parent: 1, group: 700, name: 'node', args: ['astro.mjs', 'dev'], pssKilobytes: 500_000 },
  { pid: 701, parent: 1, group: 701, name: 'WebKitWebProces', pssKilobytes: 400_000 },
  {
    pid: 702,
    parent: 1,
    group: 702,
    name: 'xargs',
    args: ['node', 'launcher.mjs', '--data-folder=/home/other/.config/Webstudio', '--after-server'],
    pssKilobytes: 200,
  },
  { pid: 703, parent: 1, group: 703, name: 'node', environment: [`${SERVER_MARK_VARIABLE}=ffffffffffffffffffffffffffffffff`], pssKilobytes: 70_000 },
  { pid: 704, parent: 1, group: 704, name: 'kworker' },
];

test("the kernel's own line for a process is read past a name with spaces and brackets in it", () => {
  assert.deepEqual(parseStat('4242 (Web Content (x)) S 100 4000 4001 34816 -1 0 0'), {
    parentPid: 100,
    groupId: 4000,
    sessionId: 4001,
    terminal: 34_816,
    name: 'Web Content (x)',
  });
  assert.equal(parseStat('not a stat line'), undefined);
  assert.equal(parseStat('1 (init) S x y z w'), undefined);
  assert.equal(parsePss('Rss:   2048 kB\nPss:               1024 kB\nPss_Dirty:  12 kB\n'), 1024);
  assert.equal(parsePss('Rss: 1 kB\n'), undefined);
});

test("the app's processes are found by who started them, with what is left out named", () => {
  const found = appProcesses(readProcessTable(fakeProc(PROCESSES)), APP);
  const verdicts = Object.fromEntries(found.map(({ row, verdict }) => [row.pid, verdict.kind === 'counted' ? verdict.role : `left out: ${verdict.reason}`]));
  assert.deepEqual(verdicts, {
    100: 'shell',
    101: 'webview',
    102: 'webview',
    200: 'server',
    201: 'helper',
    300: 'helper',
    301: 'helper',
    400: 'left out: site-program',
    401: 'left out: site-program',
    500: 'terminal',
    501: 'left out: terminal-program',
    600: 'guard',
  });
});

test('proportional memory is summed over the counted processes, and over the left-out ones apart', () => {
  const sample = measureApp(APP, fakeProc(PROCESSES));
  assert.equal(sample.countedKilobytes, 60_000 + 90_000 + 16_000 + 50_000 + 30_000 + 40_000 + 5_000 + 4_000 + 200);
  assert.equal(sample.excludedKilobytes, 300_000 + 20_000 + 150_000);
  assert.equal(megabytesOf(sample.countedKilobytes), 295_200 / 1024);
});

test("an agent's program and what it starts are named and left out, by the line the server logs", () => {
  const started = formatAgentProgramLine({ agent: 'opencode', pid: 800 });
  assert.match(started, AGENT_PROGRAM_LINE, "the report reads the server's own line");
  assert.deepEqual(parseAgentProgramLine(started), { agent: 'opencode', pid: 800 });
  assert.equal(parseAgentProgramLine('[ai] prewarm skipped: not-started'), undefined);
  const log = ['Server listening', started, '', `${formatAgentProgramLine({ agent: 'codex', pid: 900 })}\r`, '{"type":"webstudio-first-frame"}'].join('\n');
  assert.deepEqual(agentProgramPids(log), [800, 900]);
  assert.deepEqual(agentProgramPids(''), []);

  // An agent's environment holds no variable of Webstudio's, so only the log says whose these are.
  const root = fakeProc([
    ...PROCESSES,
    { pid: 800, parent: 200, group: 800, name: 'opencode', args: ['acp'], pssKilobytes: 90_000 },
    { pid: 801, parent: 800, group: 800, name: 'opencode', args: ['serve'], pssKilobytes: 250_000 },
  ]);
  const verdicts = (identity: AppIdentity): Record<string, string> =>
    Object.fromEntries(
      appProcesses(readProcessTable(root), identity)
        .filter(({ row }) => row.pid === 800 || row.pid === 801)
        .map(({ row, verdict }) => [row.pid, verdict.kind === 'counted' ? verdict.role : `left out: ${verdict.reason}`]),
    );
  assert.deepEqual(verdicts({ ...APP, agentProgramPids: [800] }), { 800: 'left out: agent-program', 801: 'left out: agent-program' });
  assert.deepEqual(verdicts(APP), { 800: 'helper', 801: 'helper' }, "a program the log does not name is the app's own helper");
  const apart = measureApp({ ...APP, agentProgramPids: [800] }, root);
  assert.equal(apart.countedKilobytes, measureApp(APP, fakeProc(PROCESSES)).countedKilobytes, 'the app is counted as it was');
  assert.equal(apart.excludedKilobytes, 300_000 + 20_000 + 150_000 + 90_000 + 250_000);
});

test('a server with no mark is still found by its group, and a program that ended while it was read counts for nothing', () => {
  const root = fakeProc(PROCESSES);
  // Ended between the listing and the read: its folder is there, its memory is not.
  fs.rmSync(path.join(root, '201', 'smaps_rollup'));
  const sample = measureApp({ ...APP, mark: undefined }, root);
  const counted = sample.processes.filter((each) => each.verdict.kind === 'counted').map((each) => each.row.pid);
  // Without the mark, what the server started in groups of their own is found as its descendants.
  assert.deepEqual(counted, [100, 101, 102, 200, 201, 300, 301, 500, 600]);
  assert.equal(sample.processes.find((each) => each.row.pid === 201)?.pssKilobytes, 0);
});

test('the variables the report looks for are the ones the server and the launcher set', () => {
  assert.equal(SITE_PROGRAM_VARIABLE, SERVER_SITE_VARIABLE);
  assert.equal(SERVER_MARK_VARIABLE, BRIDGE_MARK_VARIABLE);
});

test('a limit is kept only by a figure under it: at the limit, over it or not measured, the report fails', () => {
  const kept: Measurements = {
    idleStartScreenMegabytes: 240,
    idleProjectMegabytes: 299.9,
    fullLoadPeakMegabytes: 900,
    launchSeconds: 2,
    interactiveSeconds: 3,
    openProjectSeconds: 4,
  };
  assert.ok(allKept(judge(kept, OWNER_LIMITS)));
  const outcomes = (measured: Measurements): readonly string[] => judge(measured, OWNER_LIMITS).map((verdict) => verdict.outcome);
  assert.deepEqual(outcomes({ ...kept, idleProjectMegabytes: 300 }), ['pass', 'missed', 'pass', 'pass', 'pass', 'pass']);
  assert.deepEqual(outcomes({ ...kept, fullLoadPeakMegabytes: 1024.1, launchSeconds: 5 }), ['pass', 'pass', 'missed', 'missed', 'pass', 'pass']);
  assert.deepEqual(outcomes({ ...kept, fullLoadPeakMegabytes: undefined }), ['pass', 'pass', 'not-measured', 'pass', 'pass', 'pass']);
  assert.equal(allKept(judge({ ...kept, fullLoadPeakMegabytes: undefined }, OWNER_LIMITS)), false);
  // A change that adds 50 MB at idle (openspec resource-limits, "A missed limit fails the check").
  const heavier = judge({ ...kept, idleStartScreenMegabytes: 290 + 50 }, OWNER_LIMITS);
  assert.equal(allKept(heavier), false);
  const table = formatVerdicts(heavier);
  assert.match(table, /Idle, start screen\s+340\.0 MB\s+under 300 MB\s+MISSED/);
  assert.match(table, /Launch\s+2\.00 s\s+under 5 s\s+pass/);
  // A deliberately low limit fails a run that keeps the owner's.
  assert.equal(allKept(judge(kept, { ...OWNER_LIMITS, launchSeconds: 0.1 })), false);
});

test("the owner's limits are the ones in the plan", () => {
  assert.deepEqual(OWNER_LIMITS, { idleMegabytes: 300, fullLoadMegabytes: 1024, launchSeconds: 5, interactiveSeconds: 10, openProjectSeconds: 10 });
});

test("the first-frame line is told from every other line of the server's log", () => {
  assert.ok(isFirstFrameLine(formatFirstFrameLine().trim()));
  assert.equal(isFirstFrameLine(formatReadyLine({ url: 'http://127.0.0.1:1/?token=a', handOffToken: 'b' }).trim()), false);
  assert.equal(isFirstFrameLine('[server] a line of log'), false);
});

test('the sites the report opens are the same on every run, and the large one holds what the full-load session uses', () => {
  const sources = { modulesFolder: path.join(temporaryFolder(), 'node_modules'), appFolder: path.join(temporaryFolder(), 'app') };
  fs.mkdirSync(path.join(sources.modulesFolder, 'astro'), { recursive: true });
  fs.writeFileSync(path.join(sources.modulesFolder, 'astro', 'package.json'), '{"name":"astro"}');
  fs.mkdirSync(sources.appFolder);
  fs.writeFileSync(path.join(sources.appFolder, 'webstudio-app.json'), '{}');
  const first = writeSite(path.join(temporaryFolder(), 'large'), LARGE_SITE, sources);
  const second = writeSite(path.join(temporaryFolder(), 'large'), LARGE_SITE, sources);
  assert.deepEqual([first.files, first.bytes], [second.files, second.bytes]);
  const read = (folder: string, file: string): string => fs.readFileSync(path.join(folder, file), 'utf8');
  for (const file of ['src/pages/index.astro', 'src/pages/long.astro', 'src/components/layout/NorthBlock1.astro']) {
    assert.equal(read(first.folder, file), read(second.folder, file), file);
  }
  assert.equal(fs.readdirSync(path.join(first.folder, 'src', 'pages')).length, LARGE_SITE.pageCount + 1);
  assert.equal((read(first.folder, 'src/pages/long.astro').match(/ section \d+"/g) ?? []).length, LARGE_SITE.longPageSections);
  assert.match(read(first.folder, 'src/pages/index.astro'), /<h1 class="report-headline">Home<\/h1>/);
  assert.ok(fs.existsSync(path.join(first.folder, '.webstudio', 'apps', 'selection-outline', 'webstudio-app.json')));
  assert.ok(fs.lstatSync(path.join(first.folder, 'node_modules', 'astro')).isSymbolicLink(), 'Astro is linked, and the site keeps its own caches');
  const reference = writeSite(path.join(temporaryFolder(), 'reference'), REFERENCE_SITE, sources);
  assert.equal(fs.existsSync(path.join(reference.folder, '.webstudio')), false);
  assert.throws(() => writeSite(path.join(temporaryFolder(), 'none'), REFERENCE_SITE, { ...sources, modulesFolder: temporaryFolder() }), /holds no Astro/);
});

test('the report takes --only-full-load, and refuses it beside --skip-full-load', () => {
  const script = repoPath('scripts/reports/resourceReport.mts');
  const run = (...options: readonly string[]) =>
    spawnSync(process.execPath, [script, `--app=${path.join(temporaryFolder(), 'no-app')}`, ...options], { encoding: 'utf8' });
  const both = run('--only-full-load', '--skip-full-load');
  assert.notEqual(both.status, 0);
  assert.match(both.stderr, /leave nothing to measure/);
  // Accepted: what it then stops at is the app folder that is not there.
  const alone = run('--only-full-load');
  assert.notEqual(alone.status, 0);
  assert.doesNotMatch(alone.stderr, /leave nothing to measure|Unknown option/);
});
