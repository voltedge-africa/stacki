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
import type { AppFolder } from '../../../desktop/bridge/appFolder.ts';
import { launchApp, type RunningApp } from './appRun.mts';
import { FIXTURE_APP_ID, HEADLINE_SELECTOR } from './fixtureSite.mts';
import { FRAME_ACTOR, inspectPage, type InspectedPage } from './pageInspector.mts';
import { megabytesOf, type Measurements } from './resourceLimits.mts';
import { measureApp, type MemorySample } from './appProcesses.mts';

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
  readonly notes: readonly string[];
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

export async function runSession(options: SessionOptions): Promise<SessionResult> {
  const notes: string[] = [];
  const app = await launchApp(options);
  const page = new PageDriver(options.inspectPort);
  try {
    const launchedAtMs = Math.max(app.windowShownAtMs, app.firstFrameAtMs);
    options.log(
      `launch: window ${seconds(app.startedAtMs, app.windowShownAtMs).toFixed(2)} s, first frame ${seconds(app.startedAtMs, app.firstFrameAtMs).toFixed(2)} s`,
    );

    // Interactive: a click on a control of the start screen, and what the click opens.
    await page.until('the start screen', `document.querySelector('button[aria-label="Settings"]') !== null`);
    await page.evaluate(clickButton('Settings'));
    const interactiveAtMs = await page.until('the settings a click opens', `document.querySelector('.app-settings-layout') !== null`);
    await page.evaluate(clickButton('Close settings'));
    await page.until('the settings to close', `document.querySelector('.app-settings-layout') === null`);
    options.log(`interactive: ${seconds(app.startedAtMs, interactiveAtMs).toFixed(2)} s`);

    const idleStartScreen = await idle(app, page, options, 'the start screen');

    // Open a project: the call is a second launch with the folder, as the system makes for a folder opened with Stacki.
    await page.evaluate('true');
    const openAskedAtMs = app.launchAgain(options.referenceSite);
    const openedAtMs = await page.until('the canvas answering a selection', SELECT_ON_CANVAS);
    options.log(`open a project: ${seconds(openAskedAtMs, openedAtMs).toFixed(2)} s`);

    const idleProject = await idle(app, page, options, 'the project open');

    const fullLoad = options.fullLoad === 'run' ? await fullLoadSession(app, page, options, notes) : undefined;
    if (fullLoad === undefined) {
      notes.push('The full-load session was skipped (--skip-full-load): its limit is not measured.');
    }
    if (options.idleSeconds !== 60) {
      notes.push(
        `Idle was read after ${String(options.idleSeconds)} seconds, not the 60 the limits name: the idle figures of this run are not the official ones.`,
      );
    }
    const crash = app.shownMessage();
    if (crash !== '') {
      throw new Error(`The app showed a notice during the run: ${crash}`);
    }
    return {
      measurements: {
        idleStartScreenMegabytes: megabytesOf(idleStartScreen.countedKilobytes),
        idleProjectMegabytes: megabytesOf(idleProject.countedKilobytes),
        fullLoadPeakMegabytes: fullLoad === undefined ? undefined : megabytesOf(fullLoad.peak.countedKilobytes),
        launchSeconds: seconds(app.startedAtMs, launchedAtMs),
        interactiveSeconds: seconds(app.startedAtMs, interactiveAtMs),
        openProjectSeconds: seconds(openAskedAtMs, openedAtMs),
      },
      idleStartScreen,
      idleProject,
      fullLoadPeak: fullLoad?.peak,
      windowShownSeconds: seconds(app.startedAtMs, app.windowShownAtMs),
      firstFrameSeconds: seconds(app.startedAtMs, app.firstFrameAtMs),
      fullLoadSamples: fullLoad?.samples ?? 0,
      notes,
    };
  } finally {
    page.disconnect();
    await app.stop();
  }
}

/** Leaves the app alone for the idle wait, with the inspector disconnected, and reads memory once at its end. */
async function idle(app: RunningApp, page: PageDriver, options: SessionOptions, where: string): Promise<MemorySample> {
  page.disconnect();
  options.log(`idle on ${where}: waiting ${String(options.idleSeconds)} s untouched`);
  await pause(options.idleSeconds * 1000);
  const sample = measureApp(app.identity);
  options.log(`idle on ${where}: ${megabytesOf(sample.countedKilobytes).toFixed(1)} MB`);
  return sample;
}

async function fullLoadSession(
  app: RunningApp,
  page: PageDriver,
  options: SessionOptions,
  notes: string[],
): Promise<{ readonly peak: MemorySample; readonly samples: number }> {
  let peak = measureApp(app.identity);
  let samples = 1;
  const sampler = setInterval(() => {
    const now = measureApp(app.identity);
    samples += 1;
    if (now.countedKilobytes > peak.countedKilobytes) {
      peak = now;
    }
  }, SESSION.sampleMs);
  const step = (name: string): void => options.log(`full load: ${name} (peak so far ${megabytesOf(peak.countedKilobytes).toFixed(1)} MB)`);
  try {
    step('opening the large site');
    await page.evaluate('true');
    app.launchAgain(options.largeSite);
    await page.until(
      'the large site in the canvas',
      `document.querySelector('.project-name, [aria-label="Back to all projects"]') !== null && ${SELECT_ON_CANVAS}`,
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
    await page.until('the long page answering a selection', SELECT_ON_CANVAS);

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
  return { peak, samples };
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
