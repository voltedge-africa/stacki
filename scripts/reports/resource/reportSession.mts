// One measured run of the desktop app (scripts/reports/resourceReport.mts): the five limits, in the order a person
// meets them.
//
//   1. Launch: the launcher is started; the window is on the screen and the page has drawn its first frame.
//   2. Interactive: the start screen's Settings button is clicked and the settings open. Then they are closed.
//   3. Idle on the start screen: nothing is touched for the idle wait, and memory is read once at its end.
//   4. Open a project: a second launch hands the reference site to the running app (what a double click on a folder
//      does), and a click on the canvas selects the clicked element in the Navigator.
//   5. Idle with the project open: nothing is touched for the idle wait, and memory is read once at its end.
//   6. Full load: the large site is opened, every rail panel and the settings are opened (the Code panel with a
//      question to code intelligence, as its editor asks for an open file), the long page is opened,
//      the component palette is browsed (each hover makes a live preview), a terminal prints ten thousand lines, the
//      installed app is run and the AI panel is opened. Memory is read twice a second throughout; the peak counts.
//
// The page is driven through its inspector (pageInspector.mts). While idle is waited for, the inspector is disconnected,
// so nothing but the app itself runs in the page. Dictation is not part of the session on Linux: the shell's webview
// cannot be given the microphone there (desktop/README.md), so there is nothing of it to run; the run's notes say so.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppFolder } from '../../../desktop/bridge/appFolder.ts';
import { launchApp, type RunningApp } from './appRun.mts';
import { FIXTURE_APP_ID, HEADLINE_SELECTOR } from './fixtureSite.mts';
import { FRAME_ACTOR, inspectPage, type InspectedPage } from './pageInspector.mts';
import { megabytesOf, type Measurements } from './resourceLimits.mts';
import { measureApp, readProcessTable, type MemorySample } from './appProcesses.mts';

/** The rail's panels, by the start of each button's label: every one is opened in the full-load session. */
const RAIL_PANELS = [
  'Add elements',
  'Pages',
  'Navigator',
  'Assets',
  'CMS',
  'Variables',
  'Git',
  'Components',
  'Apps',
  'Code',
  'Files',
  'Style selectors',
  'Audits',
  'Settings (',
  'AI chat',
] as const;

const SESSION = {
  /** How long a step of the session may take before the run fails with what it was waiting for. */
  stepMsMax: 120_000,
  pollMs: 50,
  /** How long the session stays on a panel, as a person reading it would. */
  panelDwellMs: 1_200,
  /** Components hovered in the palette, each long enough for its live preview to load. */
  paletteHovers: 120,
  paletteDwellMs: 250,
  terminalLines: 10_000,
  /** How long the terminal prints nothing before its shell is taken to be ready for a command. */
  terminalQuietMs: 1_000,
  /** Twice a second: a peak shorter than that is a spike no person's computer would notice. */
  sampleMs: 500,
  /** After the last step, for what it started to finish allocating. */
  settleMs: 5_000,
  /** How long the canvas may leave a click unanswered before it is loaded again (untilCanvasSelects). */
  canvasSilenceMs: 20_000,
} as const;

export interface SessionOptions {
  readonly app: AppFolder;
  readonly display: string;
  readonly workFolder: string;
  readonly inspectPort: number;
  /** The limits say 60; a shorter wait is for trying the script out and makes the run's idle figures unofficial. */
  readonly idleSeconds: number;
  readonly referenceSite: string;
  readonly largeSite: string;
  readonly fullLoad: 'run' | 'skip';
  /** `skip` leaves out the launch nobody touches: its idle and launch figures are then not measured. */
  readonly idleLaunch: 'run' | 'skip';
  readonly log: (line: string) => void;
}

export interface SessionResult {
  readonly measurements: Measurements;
  readonly idleStartScreen: MemorySample | undefined;
  readonly idleProject: MemorySample | undefined;
  readonly fullLoadPeak: MemorySample | undefined;
  /** How long the window and the first frame each took, which the launch figure is the later of. */
  readonly windowShownSeconds: number | undefined;
  readonly firstFrameSeconds: number | undefined;
  readonly fullLoadSamples: number;
  /**
   * Each time an agent's program was found running when none may be: while idle, and anywhere in the full-load
   * session, which sends no message. Agent programs are counted apart from the app only because the app starts none
   * before the person's first message (docs/plans/thin-client.md, "Agent programs"), so one found here fails the run.
   */
  readonly agentProgramsTooEarly: readonly string[];
  /** The most the agent programs held together at any reading, for the record: they are outside the limits. */
  readonly agentProgramsPeakMegabytes: number;
  /** What the app held as each step of the full-load session ended, in the session's order: where the peak comes from. */
  readonly fullLoadSteps: readonly SessionStep[];
  readonly notes: readonly string[];
}

export interface SessionStep {
  readonly name: string;
  readonly sample: MemorySample;
}

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));
const seconds = (fromMs: number, toMs: number): number => (toMs - fromMs) / 1000;

/** The page, reconnected when its inspector went away (a reload on a change of project can close it). */
class PageDriver {
  private page: InspectedPage | undefined = undefined;
  private readonly port: number;

  constructor(port: number) {
    this.port = port;
  }

  async evaluate(expression: string): Promise<unknown> {
    // Every scripted step is a person's: the pointer moves first, so that the editor does not rest under the script
    // (src/lib/pageIdle.ts). The idle waits are read with no inspector at all, so nothing here can shorten them.
    const asPerson = `(window.dispatchEvent(new PointerEvent('pointermove')), ${expression})`;
    try {
      return await (await this.connected()).evaluate(asPerson);
    } catch {
      // Once more on a new connection; a second failure is the expression's own.
      this.disconnect();
      return await (await this.connected()).evaluate(asPerson);
    }
  }

  disconnect(): void {
    this.page?.close();
    this.page = undefined;
  }

  private async connected(): Promise<InspectedPage> {
    if (this.page === undefined) {
      const page = await inspectPage(this.port, 30_000);
      await page.runInEveryDocument(FRAME_ACTOR);
      this.page = page;
    }
    return this.page;
  }

  /** Polls `expression` until it is true. Rejects after the step's bound, naming what was waited for. */
  async until(what: string, expression: string): Promise<number> {
    const deadlineMs = performance.now() + SESSION.stepMsMax;
    let last: unknown = undefined;
    while (performance.now() < deadlineMs) {
      try {
        last = await this.evaluate(expression);
      } catch (error: unknown) {
        last = error instanceof Error ? error.message : String(error);
      }
      if (last === true) {
        return performance.now();
      }
      await pause(SESSION.pollMs);
    }
    throw new Error(`The page never showed ${what}; last seen: ${JSON.stringify(last)}`);
  }
}

const text = (value: string): string => JSON.stringify(value);

/** Clicks the first button whose label starts with `label`; true when there was one. */
function clickButton(label: string): string {
  return `(() => { const button = document.querySelector('button[aria-label^=${text(label)}]'); if (button === null) { return false; } button.click(); return true; })()`;
}

/** Asks the canvas to click the headline, and says whether the Navigator has it selected. */
const SELECT_ON_CANVAS = `(() => {
  const canvas = document.querySelector('iframe[title="Site preview"]');
  if (canvas === null || canvas.contentWindow === null) { return false; }
  const selected = [...document.querySelectorAll('.structure-node.selected .label')].some((label) => label.textContent.trim().includes(${text(HEADLINE_SELECTOR)}));
  if (!selected) { canvas.contentWindow.postMessage({ reportAsk: { kind: 'click', id: 'select', selector: ${text(HEADLINE_SELECTOR)} } }, '*'); }
  return selected;
})()`;

/**
 * Two launches. The first is a person's: no inspector, nothing driven, so the launch time and both idle figures are
 * the app's own and not the instrument's. The second is driven through the inspector, for what needs the page to be
 * asked: the first input answered, a project opened to a selection, and the full-load session.
 */
/**
 * Waits for the canvas to answer a click with a selection. The actor that clicks for the report is put into every
 * document that loads while the inspector is connected (pageInspector.mts); a canvas that loaded while the inspector
 * was away (it reconnects after a failed call) has none, and would stay silent for ever. So a canvas that has not
 * answered after `canvasSilenceMs` is loaded again, once, which a person does with the reload button.
 */
async function untilCanvasSelects(page: PageDriver, what: string, log: (line: string) => void): Promise<number> {
  const silentAtMs = performance.now() + SESSION.canvasSilenceMs;
  // Ends when the canvas answers or at the time the silence allows.
  while (performance.now() < silentAtMs) {
    if ((await page.evaluate(SELECT_ON_CANVAS).catch(() => false)) === true) {
      return performance.now();
    }
    await pause(SESSION.pollMs);
  }
  log(`${what}: no answer after ${String(SESSION.canvasSilenceMs / 1000)} s, so the canvas is loaded again`);
  await page.evaluate(
    `(() => { const canvas = document.querySelector('iframe[title="Site preview"]'); if (canvas !== null) { canvas.src = String(canvas.src); } return true; })()`,
  );
  return page.until(what, SELECT_ON_CANVAS);
}

export async function runSession(options: SessionOptions): Promise<SessionResult> {
  const notes: string[] = [];
  const agentPrograms = new AgentProgramWatch();
  const quiet = options.idleLaunch === 'run' ? await quietLaunch(options, agentPrograms) : undefined;
  if (quiet === undefined) {
    notes.push('The launch nobody touches was skipped (--only-full-load): the idle and launch limits are not measured.');
  }
  if (quiet !== undefined && quiet.otherWebKitProcesses > 0) {
    notes.push(
      `${String(quiet.otherWebKitProcesses)} WebKit processes of other programs were running. Proportional memory divides WebKit's libraries among every process that has them loaded, so the webview's figures here are lower than on a computer where the app is the only one (by up to 45 MB, measured).`,
    );
  }
  const driven = await drivenLaunch(options, notes, agentPrograms);
  if (quiet !== undefined && options.idleSeconds !== 60) {
    notes.push(
      `Idle was read after ${String(options.idleSeconds)} seconds, not the 60 the limits name: the idle figures of this run are not the official ones.`,
    );
  }
  return {
    measurements: {
      idleStartScreenMegabytes: quiet === undefined ? undefined : megabytesOf(quiet.idleStartScreen.countedKilobytes),
      idleProjectMegabytes: quiet === undefined ? undefined : megabytesOf(quiet.idleProject.countedKilobytes),
      fullLoadPeakMegabytes: driven.fullLoad === undefined ? undefined : megabytesOf(driven.fullLoad.peak.countedKilobytes),
      launchSeconds: quiet === undefined ? undefined : Math.max(quiet.windowShownSeconds, quiet.firstFrameSeconds),
      interactiveSeconds: driven.interactiveSeconds,
      openProjectSeconds: driven.openProjectSeconds,
    },
    idleStartScreen: quiet?.idleStartScreen,
    idleProject: quiet?.idleProject,
    fullLoadPeak: driven.fullLoad?.peak,
    windowShownSeconds: quiet?.windowShownSeconds,
    firstFrameSeconds: quiet?.firstFrameSeconds,
    fullLoadSamples: driven.fullLoad?.samples ?? 0,
    fullLoadSteps: driven.fullLoad?.steps ?? [],
    agentProgramsTooEarly: agentPrograms.tooEarly,
    agentProgramsPeakMegabytes: megabytesOf(agentPrograms.peakKilobytes),
    notes,
  };
}

/** Notes every reading in which an agent's program was alive, and the most they held. */
class AgentProgramWatch {
  readonly tooEarly: string[] = [];
  peakKilobytes = 0;
  private readonly told = new Set<string>();

  /** `when` says where in the run the reading was taken; each place is told once. */
  note(sample: MemorySample, when: string): void {
    const programs = sample.processes.filter((process) => process.verdict.kind === 'excluded' && process.verdict.reason === 'agent-program');
    if (programs.length === 0) {
      return;
    }
    this.peakKilobytes = Math.max(
      this.peakKilobytes,
      programs.reduce((sum, process) => sum + process.pssKilobytes, 0),
    );
    if (!this.told.has(when)) {
      this.told.add(when);
      const names = programs.map((process) => `${process.row.name} (${megabytesOf(process.pssKilobytes).toFixed(0)} MB)`).join(', ');
      this.tooEarly.push(`${when}: ${names}`);
    }
  }
}

interface QuietLaunch {
  readonly windowShownSeconds: number;
  readonly firstFrameSeconds: number;
  readonly idleStartScreen: MemorySample;
  readonly idleProject: MemorySample;
  /** WebKit processes that are not the app's, counted when the start screen's idle was read. */
  readonly otherWebKitProcesses: number;
}

/** The kernel's short name of a WebKitGTK page process (`WebKitWebProcess`, cut to its fifteen characters). */
const WEBKIT_PAGE_PROCESS_NAME = 'WebKitWebProces';

/** The launch a person makes: started, left alone, given a project as a second launch gives one, left alone again. */
async function quietLaunch(options: SessionOptions, agentPrograms: AgentProgramWatch): Promise<QuietLaunch> {
  const app = await launchApp({ ...options, workFolder: path.join(options.workFolder, 'quiet'), inspectPort: undefined });
  try {
    const windowShownSeconds = seconds(app.startedAtMs, app.windowShownAtMs);
    const firstFrameSeconds = seconds(app.startedAtMs, app.firstFrameAtMs);
    options.log(`launch: window ${windowShownSeconds.toFixed(2)} s, first frame ${firstFrameSeconds.toFixed(2)} s`);
    const idleStartScreen = await idle(app, options, 'the start screen');
    agentPrograms.note(idleStartScreen, 'idle on the start screen');
    const own = new Set(idleStartScreen.processes.map((process) => process.row.pid));
    const otherWebKitProcesses = readProcessTable().filter((row) => row.name === WEBKIT_PAGE_PROCESS_NAME && !own.has(row.pid)).length;

    app.launchAgain(options.referenceSite);
    // With no inspector the page cannot be asked whether the project is open; the site's own dev server running is
    // the server's sign that it is, and the idle wait that follows is far longer than the canvas takes to show it.
    const deadlineMs = performance.now() + SESSION.stepMsMax;
    while (!measureApp(app.identity).processes.some((process) => process.verdict.kind === 'excluded' && process.verdict.reason === 'site-program')) {
      if (performance.now() > deadlineMs) {
        throw new Error("The project's dev server never started after the second launch named the reference site");
      }
      await pause(SESSION.pollMs);
    }
    const idleProject = await idle(app, options, 'the project open');
    agentPrograms.note(idleProject, 'idle with the project open');
    const crash = app.shownMessage();
    if (crash !== '') {
      throw new Error(`The app showed a notice during the run: ${crash}`);
    }
    return { windowShownSeconds, firstFrameSeconds, idleStartScreen, idleProject, otherWebKitProcesses };
  } finally {
    await app.stop();
  }
}

interface DrivenLaunch {
  readonly interactiveSeconds: number;
  readonly openProjectSeconds: number;
  readonly fullLoad: FullLoad | undefined;
}

async function drivenLaunch(options: SessionOptions, notes: string[], agentPrograms: AgentProgramWatch): Promise<DrivenLaunch> {
  const app = await launchApp({ ...options, workFolder: path.join(options.workFolder, 'driven') });
  const page = new PageDriver(options.inspectPort);
  try {
    // Interactive: a click on a control of the start screen, and what the click opens.
    await page.until('the start screen', `document.querySelector('button[aria-label="Settings"]') !== null`);
    await page.evaluate(clickButton('Settings'));
    const interactiveAtMs = await page.until('the settings a click opens', `document.querySelector('.app-settings-layout') !== null`);
    await page.evaluate(clickButton('Close settings'));
    await page.until('the settings to close', `document.querySelector('.app-settings-layout') === null`);
    options.log(`interactive: ${seconds(app.startedAtMs, interactiveAtMs).toFixed(2)} s`);

    // Open a project: the call is a second launch with the folder, as the system makes for a folder opened with Webstudio.
    await page.evaluate('true');
    const openAskedAtMs = app.launchAgain(options.referenceSite);
    const openedAtMs = await untilCanvasSelects(page, 'the canvas answering a selection', options.log);
    options.log(`open a project: ${seconds(openAskedAtMs, openedAtMs).toFixed(2)} s`);

    const fullLoad = options.fullLoad === 'run' ? await fullLoadSession(app, page, options, notes, agentPrograms) : undefined;
    if (fullLoad === undefined) {
      notes.push('The full-load session was skipped (--skip-full-load): its limit is not measured.');
    }
    const crash = app.shownMessage();
    if (crash !== '') {
      throw new Error(`The app showed a notice during the run: ${crash}`);
    }
    return { interactiveSeconds: seconds(app.startedAtMs, interactiveAtMs), openProjectSeconds: seconds(openAskedAtMs, openedAtMs), fullLoad };
  } finally {
    page.disconnect();
    await app.stop();
  }
}

/** Leaves the app alone for the idle wait and reads memory once at its end. */
async function idle(app: RunningApp, options: SessionOptions, where: string): Promise<MemorySample> {
  options.log(`idle on ${where}: waiting ${String(options.idleSeconds)} s untouched`);
  await pause(options.idleSeconds * 1000);
  const sample = measureApp(app.identity);
  options.log(`idle on ${where}: ${megabytesOf(sample.countedKilobytes).toFixed(1)} MB`);
  return sample;
}

interface FullLoad {
  readonly peak: MemorySample;
  readonly samples: number;
  readonly steps: readonly SessionStep[];
}

async function fullLoadSession(
  app: RunningApp,
  page: PageDriver,
  options: SessionOptions,
  notes: string[],
  agentPrograms: AgentProgramWatch,
): Promise<FullLoad> {
  let peak = measureApp(app.identity);
  let samples = 1;
  const steps: SessionStep[] = [];
  let running: string | undefined = undefined;
  const sampler = setInterval(() => {
    const now = measureApp(app.identity);
    samples += 1;
    // The session sends no message to any agent, so no agent's program may be alive anywhere in it.
    agentPrograms.note(now, `full load, during "${running ?? 'its start'}"`);
    if (now.countedKilobytes > peak.countedKilobytes) {
      peak = now;
    }
  }, SESSION.sampleMs);
  // A step's record is what the app held when the step ended, which is when the next one is named.
  const step = (name: string): void => {
    if (running !== undefined) {
      const sample = measureApp(app.identity);
      steps.push({ name: running, sample });
      const largest = [...sample.processes].sort((first, second) => second.pssKilobytes - first.pssKilobytes).slice(0, 4);
      options.log(
        `full load: ${running} ended at ${megabytesOf(sample.countedKilobytes).toFixed(1)} MB: ${largest.map((process) => `${process.row.name} ${megabytesOf(process.pssKilobytes).toFixed(0)}`).join(', ')}`,
      );
    }
    running = name;
    options.log(`full load: ${name} (peak so far ${megabytesOf(peak.countedKilobytes).toFixed(1)} MB)`);
  };
  try {
    step('opening the large site');
    // The page that has the reference site open is marked: a change of project loads the page anew, and the mark is
    // how the wait below tells the new page from the old one, which still answers a selection.
    await page.evaluate('(window.reportEarlierProject = true)');
    app.launchAgain(options.largeSite);
    await page.until(
      'the large site in the canvas',
      `window.reportEarlierProject === undefined && document.querySelector('.project-name, [aria-label="Back to all projects"]') !== null && ${SELECT_ON_CANVAS}`,
    );

    for (const panel of RAIL_PANELS) {
      step(`panel ${panel.replace(' (', '')}`);
      if ((await page.evaluate(clickButton(panel))) !== true) {
        throw new Error(`The rail has no "${panel}" panel: the session's list no longer matches the app`);
      }
      if (panel === 'Code') {
        // The code editor asks code intelligence about the file it has open, which starts that process: the largest
        // one the app has. The session asks the same question over the same bridge, so that every run counts it and
        // none depends on whether the panel happened to have a file open.
        await page.until('code intelligence to answer', askCodeIntelligence(options.largeSite, CODE_QUESTION_FILE));
      }
      await pause(SESSION.panelDwellMs);
    }
    notes.push(
      `Code intelligence was asked one question about ${CODE_QUESTION_FILE} when the Code panel opened. It ends a few seconds after the last visible code editor closes, so it is in the steps that show one and not in later ones.`,
    );

    step('settings');
    await page.evaluate(clickButton('Settings'));
    await page.until('the settings', `document.querySelector('.app-settings-layout') !== null`);
    await pause(SESSION.panelDwellMs);
    await page.evaluate(clickButton('Close settings'));

    step('the long page');
    await page.evaluate(clickButton('Pages'));
    await page.until(
      'the long page in the Pages panel',
      `(() => { const row = document.querySelector('[data-tooltip="/long"]'); if (row === null) { return false; } row.click(); return true; })()`,
    );
    await page.until('the long page in the canvas', `(document.querySelector('iframe[title="Site preview"]')?.src ?? '').includes('/long')`);
    await untilCanvasSelects(page, 'the long page answering a selection', options.log);

    step(`the palette, ${String(SESSION.paletteHovers)} components`);
    // A selection the long page answers late still opens the Navigator, over the panel asked for next: the palette is
    // asked for after a dwell, and again for as long as it is not the panel on show.
    await pause(SESSION.panelDwellMs);
    await page.until(
      'the component palette',
      `(() => { if (document.querySelector('.palette-item') !== null) { return true; } const rail = document.querySelector('button[aria-label^="Components"]'); if (rail !== null && !rail.classList.contains('on')) { rail.click(); } return false; })()`,
    );
    const paletteSize = Number(await page.evaluate(`document.querySelectorAll('.palette-item').length`));
    for (let index = 0; index < Math.min(SESSION.paletteHovers, paletteSize); index += 1) {
      await page.evaluate(hoverPaletteItem(index));
      await pause(SESSION.paletteDwellMs);
    }

    step(`a terminal with ${String(SESSION.terminalLines)} lines`);
    await page.evaluate(
      `(() => { window.reportTerminal = { chars: 0 }; window.avb.onTerminalData((event) => { window.reportTerminal.chars += String(event.data ?? '').length; }); return true; })()`,
    );
    await page.evaluate(clickButton('Show terminal'));
    await page.until('the terminal', `document.querySelector('.xterm-helper-textarea') !== null`);
    // A prompt has to be there before the command is typed, and the shell done with starting: a person's shell prints
    // its prompt, runs the rest of its own start, and drops what was typed meanwhile. So the command is typed once the
    // terminal has printed something and then nothing more for a second.
    await page.until('the terminal to print its prompt', `window.reportTerminal.chars > 0`);
    await untilTerminalQuiet(page);
    // Pasted, then Enter pressed: a shell that takes a paste as a paste (zsh does, once it has started) keeps a pasted
    // line end as text and runs nothing until Enter is pressed.
    await page.evaluate(pasteIntoTerminal(`seq 1 ${String(SESSION.terminalLines)}`));
    await page.evaluate(PRESS_ENTER_IN_TERMINAL);
    // `seq` prints each number and a line end: 48,894 characters for ten thousand lines, more with the line ends a terminal adds.
    await page.until(
      'ten thousand lines in the terminal',
      `window.reportTerminal.chars >= 48894 ? true : \`\${window.reportTerminal.chars} characters so far\``,
    );

    step('the installed app');
    await page.evaluate(clickButton('Apps'));
    await page.until(
      'the installed app in the Apps panel',
      `(() => { const open = document.querySelector('.apps-open'); if (open === null) { return false; } open.click(); return true; })()`,
    );
    await page.until(
      'the app running',
      `[...document.querySelectorAll('iframe')].some((frame) => frame.src.includes('/app/${FIXTURE_APP_ID}/') || frame.src.includes('/signed-app/'))`,
    );
    await pause(SESSION.panelDwellMs);

    step('the AI panel, with no provider');
    await page.evaluate(clickButton('AI chat'));
    await page.until('the AI panel', `document.querySelector('.ai-frame') !== null`);
    notes.push(
      "Dictation was not run: the shell's webview cannot be given the microphone on Linux (desktop/README.md), so the app has no dictation to load there.",
    );
    notes.push('The AI panel was opened and no message was sent: an agent program found running in the session fails the run.');

    await pause(SESSION.settleMs);
    step('done');
  } finally {
    clearInterval(sampler);
  }
  return { peak, samples, steps };
}

/** Waits until the terminal has printed nothing new for a second, or for the time a step may take. */
async function untilTerminalQuiet(page: PageDriver): Promise<void> {
  const deadlineMs = performance.now() + SESSION.stepMsMax;
  let seen = Number(await page.evaluate('window.reportTerminal.chars'));
  let quietSinceMs = performance.now();
  // Ends when a second passes with no new output, or at the deadline.
  while (performance.now() < deadlineMs && performance.now() - quietSinceMs < SESSION.terminalQuietMs) {
    await pause(SESSION.pollMs);
    const now = Number(await page.evaluate('window.reportTerminal.chars'));
    if (now !== seen) {
      seen = now;
      quietSinceMs = performance.now();
    }
  }
}

/** Moves the pointer onto a palette row, as a person browsing the list does; the row then shows its live preview. */
function hoverPaletteItem(index: number): string {
  return `(() => {
    const item = document.querySelectorAll('.palette-item')[${String(index)}];
    if (item === undefined) { return false; }
    item.scrollIntoView({ block: 'center' });
    const box = item.getBoundingClientRect();
    const at = { clientX: box.left + 20, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, composed: true, view: window };
    item.dispatchEvent(new PointerEvent('pointerover', at));
    item.dispatchEvent(new PointerEvent('pointerenter', { ...at, bubbles: false }));
    item.dispatchEvent(new MouseEvent('mouseover', at));
    item.dispatchEvent(new MouseEvent('mouseenter', { ...at, bubbles: false }));
    item.dispatchEvent(new PointerEvent('pointermove', at));
    item.dispatchEvent(new MouseEvent('mousemove', at));
    return true;
  })()`;
}

/** The file of a fixture site the session asks code intelligence about: every page of the site is laid out by it. */
const CODE_QUESTION_FILE = 'src/layouts/Base.astro';

/**
 * Asks code intelligence for the problems of one file of the open project, once, and is true when it has answered
 * with them. Any other answer is given as words, which the wait then reports when it gives up.
 */
function askCodeIntelligence(projectPath: string, file: string): string {
  const request = { projectPath, path: file, text: fs.readFileSync(path.join(projectPath, file), 'utf8'), query: { kind: 'diagnostics' } };
  return `(() => {
    if (window.reportCodeAnswer === undefined) {
      window.reportCodeAnswer = 'no answer yet';
      window.avb.codeIntel(${JSON.stringify(request)}).then(
        (reply) => { window.reportCodeAnswer = reply.kind; },
        (error) => { window.reportCodeAnswer = 'failed: ' + String(error); },
      );
    }
    return window.reportCodeAnswer === 'diagnostics' ? true : window.reportCodeAnswer;
  })()`;
}

/** Pastes text into the terminal that has the panel, which is how typed text reaches its shell. */
function pasteIntoTerminal(typed: string): string {
  return `(() => {
    const field = document.querySelector('.xterm-helper-textarea');
    field.focus();
    const data = new DataTransfer();
    data.setData('text/plain', ${text(typed)});
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return true;
  })()`;
}

/** The Enter key, pressed in the terminal as a keyboard presses it. */
const PRESS_ENTER_IN_TERMINAL = `(() => {
  const field = document.querySelector('.xterm-helper-textarea');
  field.focus();
  for (const type of ['keydown', 'keypress', 'keyup']) {
    field.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, charCode: type === 'keypress' ? 13 : 0, bubbles: true, cancelable: true }));
  }
  return true;
})()`;

/** Whether the tools the session reads the screen with are installed; the names of the missing ones. */
export function missingTools(): readonly string[] {
  const folders = (process.env['PATH'] ?? '').split(':');
  return ['xwininfo', 'xprop'].filter((tool) => !folders.some((folder) => fs.existsSync(`${folder}/${tool}`)));
}
