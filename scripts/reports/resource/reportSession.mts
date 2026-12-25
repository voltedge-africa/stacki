// One measured run of the desktop app (scripts/reports/resourceReport.mts): the five limits, in the order a person
// meets them.
//
//   1. Launch: the launcher is started; the window is on the screen and the page has drawn its first frame.
//   2. Interactive: the start screen's Settings button is clicked and the settings open. Then they are closed.
//   3. Idle on the start screen: nothing is touched for the idle wait, and memory is read once at its end.
//   4. Open a project: a second launch hands the reference site to the running app (what a double click on a folder
//      does), and a click on the canvas selects the clicked element in the Navigator.
//   5. Idle with the project open: nothing is touched for the idle wait, and memory is read once at its end.
//   6. Full load: the large site is opened, every rail panel and the settings are opened, the long page is opened,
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
  readonly log: (line: string) => void;
}

export interface SessionResult {
  readonly measurements: Measurements;
  readonly idleStartScreen: MemorySample | undefined;
  readonly idleProject: MemorySample | undefined;
  readonly fullLoadPeak: MemorySample | undefined;
  /** How long the window and the first frame each took, which the launch figure is the later of. */
  readonly windowShownSeconds: number;
  readonly firstFrameSeconds: number;
  readonly fullLoadSamples: number;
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
    try {
      return await (await this.connected()).evaluate(expression);
    } catch {
      // Once more on a new connection; a second failure is the expression's own.
      this.disconnect();
      return await (await this.connected()).evaluate(expression);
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
  const quiet = await quietLaunch(options);
  if (quiet.otherWebKitProcesses > 0) {
    notes.push(
      `${String(quiet.otherWebKitProcesses)} WebKit processes of other programs were running. Proportional memory divides WebKit's libraries among every process that has them loaded, so the webview's figures here are lower than on a computer where the app is the only one (by up to 45 MB, measured).`,
    );
  }
  const driven = await drivenLaunch(options, notes);
  if (options.idleSeconds !== 60) {
    notes.push(
      `Idle was read after ${String(options.idleSeconds)} seconds, not the 60 the limits name: the idle figures of this run are not the official ones.`,
    );
  }
  return {
    measurements: {
      idleStartScreenMegabytes: megabytesOf(quiet.idleStartScreen.countedKilobytes),
      idleProjectMegabytes: megabytesOf(quiet.idleProject.countedKilobytes),
      fullLoadPeakMegabytes: driven.fullLoad === undefined ? undefined : megabytesOf(driven.fullLoad.peak.countedKilobytes),
      launchSeconds: Math.max(quiet.windowShownSeconds, quiet.firstFrameSeconds),
      interactiveSeconds: driven.interactiveSeconds,
      openProjectSeconds: driven.openProjectSeconds,
    },
    idleStartScreen: quiet.idleStartScreen,
    idleProject: quiet.idleProject,
    fullLoadPeak: driven.fullLoad?.peak,
    windowShownSeconds: quiet.windowShownSeconds,
    firstFrameSeconds: quiet.firstFrameSeconds,
    fullLoadSamples: driven.fullLoad?.samples ?? 0,
    fullLoadSteps: driven.fullLoad?.steps ?? [],
    notes,
  };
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
async function quietLaunch(options: SessionOptions): Promise<QuietLaunch> {
  const app = await launchApp({ ...options, workFolder: path.join(options.workFolder, 'quiet'), inspectPort: undefined });
  try {
    const windowShownSeconds = seconds(app.startedAtMs, app.windowShownAtMs);
    const firstFrameSeconds = seconds(app.startedAtMs, app.firstFrameAtMs);
    options.log(`launch: window ${windowShownSeconds.toFixed(2)} s, first frame ${firstFrameSeconds.toFixed(2)} s`);
    const idleStartScreen = await idle(app, options, 'the start screen');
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

async function drivenLaunch(options: SessionOptions, notes: string[]): Promise<DrivenLaunch> {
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

    // Open a project: the call is a second launch with the folder, as the system makes for a folder opened with Stacki.
    await page.evaluate('true');
    const openAskedAtMs = app.launchAgain(options.referenceSite);
    const openedAtMs = await untilCanvasSelects(page, 'the canvas answering a selection', options.log);
    options.log(`open a project: ${seconds(openAskedAtMs, openedAtMs).toFixed(2)} s`);

    const fullLoad = options.fullLoad === 'run' ? await fullLoadSession(app, page, options, notes) : undefined;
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

async function fullLoadSession(app: RunningApp, page: PageDriver, options: SessionOptions, notes: string[]): Promise<FullLoad> {
  let peak = measureApp(app.identity);
  let samples = 1;
  const steps: SessionStep[] = [];
  let running: string | undefined = undefined;
  const sampler = setInterval(() => {
    const now = measureApp(app.identity);
    samples += 1;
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
      await pause(SESSION.panelDwellMs);
    }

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
    await page.evaluate(clickButton('Components'));
    await page.until('the component palette', `document.querySelectorAll('.palette-item').length > 0`);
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
    // A prompt has to be there before the command is typed: a shell that is still starting would lose it.
    await page.until('the terminal to print its prompt', `window.reportTerminal.chars > 0`);
    await page.evaluate(pasteIntoTerminal(`seq 1 ${String(SESSION.terminalLines)}\n`));
    // `seq` prints each number and a line end: 48,894 characters for ten thousand lines, more with the line ends a terminal adds.
    await page.until('ten thousand lines in the terminal', `window.reportTerminal.chars >= 48894`);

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
    notes.push("The AI panel was open with no provider signed in. Whatever agent program the app started for it is in the peak's list of processes.");

    await pause(SESSION.settleMs);
    step('done');
  } finally {
    clearInterval(sampler);
  }
  return { peak, samples, steps };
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

/** Whether the tools the session reads the screen with are installed; the names of the missing ones. */
export function missingTools(): readonly string[] {
  const folders = (process.env['PATH'] ?? '').split(':');
  return ['xwininfo', 'xprop'].filter((tool) => !folders.some((folder) => fs.existsSync(`${folder}/${tool}`)));
}
