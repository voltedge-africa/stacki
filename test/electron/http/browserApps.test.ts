// Goal: a Webstudio app works in a browser's tab and in the desktop shell's page: its panel opens, draws with the UI
// kit, and every method of the Apps API answers, `canvas.snapshot` with a picture included.
// Method: launchWebstudio, which is the server in this process and this computer's Chromium, with test/fixtures/apps/api-tour
// in the project. The steps are test/helpers/appTour.ts.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test, vi } from 'vite-plus/test';
import { installTourApp, runAppTour, tourHostAnswer } from '../../helpers/appTour.ts';
import { editorPage, EDITOR_VIEWPORT, makeSite } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

// The desktop shell's window loads the same page from the same server and differs only in what it says it is.
test.for(['tab', 'shell'] as const)('an app in a %s opens, draws with the UI kit, and every API method answers', async (client, context) => {
  const root = longTemporaryFolder('webstudio-apps-tab-');
  const site = makeSite(root);
  installTourApp(site);
  // The server is in this process, so its `fetch` is where the tour's host is stood in for.
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return url.hostname === 'tour.fixture.test' ? Promise.resolve(tourHostAnswer(url, init?.body)) : real(input, init);
  });
  context.onTestFinished(() => void vi.unstubAllGlobals());
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    ...(client === 'shell' ? { client } : {}),
  });
  // Nothing an app can call was left out: a method added to the API fails here until a step calls it.
  assert.deepEqual(await runAppTour(editorPage(webstudio.page), site, 'stood-in'), []);
  await webstudio.close();
});
