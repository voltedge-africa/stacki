// Goal: on a long page the Navigator draws whole only the rows near its view, and every row is still there: scrolled to,
// a far row gets its handle and icon back and is selected by a press, and the rows left behind drop theirs.
// Method: the built interface in this computer's Chromium on a fixture page of several hundred elements
// (launchWebstudio), looked at through the Navigator's own rows. Skipped where no browser of the Chromium family is
// installed (failed instead under WEBSTUDIO_REQUIRE_BROWSER=1).
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { EDITOR_VIEWPORT, PROJECT_OPEN, editorPage, makeSite } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

const PARAGRAPHS = 300;
const PAGE = `<html lang="en">
  <head><meta charset="utf-8" /><title>Long</title></head>
  <body>
${Array.from({ length: PARAGRAPHS }, (_, index) => `    <p class="row-${String(index)}">Paragraph ${String(index)}</p>`).join('\n')}
  </body>
</html>
`;

const row = (index: number): string =>
  `[...document.querySelectorAll('.structure-node')].find((node) => node.querySelector('.label')?.textContent.trim().startsWith('.row-${String(index)}'))`;
const WHOLE = (index: number): string => `${row(index)}?.querySelector('.icon') != null`;
const LIGHT = (index: number): string => `${row(index)}?.classList.contains('is-far') === true && ${row(index)}.querySelector('.icon') === null`;

test('a long page draws whole only the Navigator rows near the view', async (context) => {
  const root = longTemporaryFolder('webstudio-navigator-rows-');
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const site = makeSite(root, { page: PAGE });
  const webstudio = await launchWebstudio(context, { project: site, userData: path.join(root, 'data'), viewport: EDITOR_VIEWPORT });
  const editor = editorPage(webstudio.page);
  await editor.until('the Navigator lists the page', PROJECT_OPEN);
  await webstudio.page.click('button[aria-label="Expand all"]');

  // Every row has its element and its words, near or not.
  await editor.until('every paragraph has its row', `${row(PARAGRAPHS - 1)} !== undefined`);
  await editor.until('the first row is whole', WHOLE(0));
  await editor.until('the last row draws its words only', LIGHT(PARAGRAPHS - 1));

  await webstudio.page.evaluate(`(${row(PARAGRAPHS - 1)}.scrollIntoView({ block: 'center' }), true)`);
  await editor.until('the row scrolled to is whole', WHOLE(PARAGRAPHS - 1));
  await editor.until('the row left behind is light', LIGHT(0));
  await webstudio.page.evaluate(`(${row(PARAGRAPHS - 1)}.click(), true)`);
  await editor.until('it is selected', `${row(PARAGRAPHS - 1)}.classList.contains('selected')`);

  await webstudio.close();
});
