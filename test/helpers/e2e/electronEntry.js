// Goal: the Electron side of the style-panel soak. It starts the app exactly as `npm run dev`
// does (dist/electron/main.js, renderer from VITE_DEV_SERVER_URL), with the fixture project
// reopened, and hands the main window to the scenario module named in STACKI_SOAK_SCENARIO.
//
// Method: an isolated user-data directory, set before the app is ready, so nothing of a
// person's own Stacki (recents, settings, the project they have open) is read or written; the
// dev reopen file main.ts reads on the renderer's first `project:pending` names the fixture.
// The window is sized for a repeatable layout and kept painting while it is behind other
// windows, because a throttled background window would hold back the very frames the
// recorder watches. The scenario's resolved value is the exit code.

const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');
const { repoPath } = require('../sources.js');
const { installWindowHiding } = require('../hideWindows.js');

const WINDOW_WIDTH_PX = 1440;
const WINDOW_HEIGHT_PX = 900;
const WINDOW_WAIT_MS_MAX = 60000;
const WINDOW_POLL_MS = 100;

const { app, BrowserWindow } = electron;
const project = process.env.STACKI_SOAK_PROJECT ?? '';
const userData = process.env.STACKI_SOAK_USER_DATA ?? '';
const scenarioModule = process.env.STACKI_SOAK_SCENARIO ?? '';
if (project.length === 0 || userData.length === 0 || scenarioModule.length === 0) {
  throw new Error('electronEntry: STACKI_SOAK_PROJECT, STACKI_SOAK_USER_DATA and STACKI_SOAK_SCENARIO are required');
}
// Before the app's main module opens its window: the soak must never appear on a person's screen.
installWindowHiding(electron);
app.setPath('userData', userData);
// A test run never touches the person's login keychain: Chromium's safe storage gets an in-memory key instead, so
// macOS never asks about (or offers to reset) an "Electron Key" while a run is going.
app.commandLine.appendSwitch('use-mock-keychain');
// The run is unattended, so its window must never take the person's screen: the app creates it hidden and shows
// it on its first frame (electron/app/windowReveal.ts), and these two calls keep it hidden. A hidden window still
// paints and answers capturePage, which is all the scenarios read; the Dock icon is hidden for the same reason.
BrowserWindow.prototype.show = function show() {};
BrowserWindow.prototype.showInactive = function showInactive() {};
app.dock?.hide();
fs.writeFileSync(path.join(userData, 'dev-reopen.json'), JSON.stringify({ path: project }), 'utf8');

async function mainWindow() {
  for (let waitedMs = 0; waitedMs < WINDOW_WAIT_MS_MAX; waitedMs += WINDOW_POLL_MS) {
    const window = BrowserWindow.getAllWindows()[0];
    if (window !== undefined) {
      return window;
    }
    await new Promise((resolve) => setTimeout(resolve, WINDOW_POLL_MS));
  }
  throw new Error('electronEntry: the main window never opened');
}

// What went wrong in the app's own page, for the message of a run that failed: an app that never drew reads as an empty window
// otherwise, whatever the reason. The first few say it; a page in trouble can repeat itself without end.
const TROUBLE_LINES_MAX = 20;
const trouble = [];
const noteTrouble = (line) => {
  if (trouble.length < TROUBLE_LINES_MAX) {
    trouble.push(line);
  }
};
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (event.level === 'error') {
      noteTrouble(`console: ${event.message} (${event.sourceId}:${event.lineNumber})`);
    }
  });
  contents.on('did-fail-load', (_failure, code, description, url) => noteTrouble(`load failed: ${description} (${code}) ${url}`));
  contents.on('render-process-gone', (_gone, details) => noteTrouble(`the page's process ended: ${details.reason}`));
});

require(repoPath('dist/electron/main.js'));

app.whenReady().then(async () => {
  let code = 1;
  try {
    const window = await mainWindow();
    window.setContentSize(WINDOW_WIDTH_PX, WINDOW_HEIGHT_PX);
    window.webContents.setBackgroundThrottling(false);
    const options = JSON.parse(process.env.STACKI_SOAK_OPTIONS ?? '{}');
    const scenario = require(scenarioModule);
    code = await scenario.runInElectron({ window, project, options });
  } catch (error) {
    console.error('[soak] the run failed:', error);
    for (const line of trouble) {
      console.error(`[soak]   ${line}`);
    }
    code = 1;
  }
  app.exit(code);
});
