// Goal: an app is installed from a file with the panel's own controls, in a browser's tab and in the desktop shell's
// page: the review names what the app may do, Cancel installs nothing, and Install installs it.
// Method: launchWebstudio with a zip of one app. In a tab the file is on the person's computer: it is sent with the
// picker's Upload button, its file input filled over DevTools. The shell's page has the system's picker, which the
// suite answers. What was installed is looked for on disk.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { writeStoredZip } from '#dist/shared/properties/appBundle.js';
import { editorPage, EDITOR_VIEWPORT, makeSite, PROJECT_OPEN } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

const MANIFEST = {
  manifestVersion: 1,
  id: 'heat-map',
  name: 'Heat map',
  version: '1.0.0',
  description: 'Shows where people look.',
  entry: 'index.html',
  window: { mode: 'panel' },
  network: [{ host: 'api.example.com', purpose: 'Reads the numbers' }],
  permissions: [{ id: 'export', label: 'Export the numbers', default: false }],
};

const files = { 'webstudio-app.json': JSON.stringify(MANIFEST), 'index.html': '<!doctype html><p>heat</p>' };

/** DevTools' name of an element, in an answer that holds one. */
function nodeIdOf(answer: unknown): number {
  const nodeId: unknown = typeof answer === 'object' && answer !== null ? Reflect.get(answer, 'nodeId') : undefined;
  assert.ok(typeof nodeId === 'number');
  return nodeId;
}

test.for(['tab', 'shell'] as const)('in a %s an app’s file is reviewed, then refused or installed', async (client, context) => {
  const root = longTemporaryFolder('webstudio-apps-review-');
  const site = makeSite(root);
  const zip = path.join(root, 'heat-map.zip');
  fs.writeFileSync(zip, writeStoredZip(Object.entries(files).map(([filePath, text]) => ({ path: filePath, bytes: new TextEncoder().encode(text) }))));
  const webstudio = await launchWebstudio(context, {
    project: site,
    userData: path.join(root, 'data'),
    viewport: EDITOR_VIEWPORT,
    ...(client === 'shell' ? { client, host: { pickerAnswers: [[zip], [zip]] } } : { questions: 'page' }),
  });
  const { page, send, until } = editorPage(webstudio.page);
  const installed = path.join(site, '.webstudio', 'apps', 'heat-map');
  const press = async (what: string, button: string): Promise<void> => {
    const found = `[...document.querySelectorAll('button, [role="menuitem"]')].find((element) => ${button})`;
    await until(what, `${found} !== undefined && ${found}.disabled !== true`);
    await page.evaluate(`(${found}.click(), true)`);
  };
  const review = async (): Promise<void> => {
    await press('the add menu opens', `element.closest('.apps-header') !== null`);
    await press('the menu offers a file', `element.textContent.includes('Install from file')`);
    if (client === 'tab') {
      await until('the picker is shown', `document.querySelector('.folder-browser input[type="file"]') !== null`);
      const tree: unknown = await send('DOM.getDocument', { depth: 0 });
      const top: unknown = typeof tree === 'object' && tree !== null ? Reflect.get(tree, 'root') : undefined;
      const found: unknown = await send('DOM.querySelector', { nodeId: nodeIdOf(top), selector: '.folder-browser input[type="file"]' });
      const nodeId = nodeIdOf(found);
      await send('DOM.setFileInputFiles', { nodeId, files: [zip] });
    }
    await until('the review is shown', `document.querySelector('.apps-card[role="dialog"]') !== null`);
  };

  await until('the project is open', PROJECT_OPEN);
  await press('the Apps panel is offered', `(element.getAttribute('aria-label') ?? '').startsWith('Apps') && element.closest('.rail') !== null`);
  await review();
  const shown = String(await page.evaluate(`document.querySelector('.apps-card[role="dialog"]').textContent`));
  for (const words of ['Heat map', '1.0.0', 'api.example.com', 'Reads the numbers', 'Export the numbers']) {
    assert.ok(shown.includes(words), `${words} is in the review: ${shown}`);
  }
  await press('it can be refused', `element.closest('.apps-card') !== null && element.textContent === 'Cancel'`);
  await until('the review is gone', `document.querySelector('.apps-card[role="dialog"]') === null`);
  assert.equal(fs.existsSync(installed), false, 'Cancel installs nothing');

  await review();
  await press('it can be accepted', `element.closest('.apps-card') !== null && element.textContent === 'Install'`);
  await until('the app is listed', `document.querySelector('.apps-row-select') !== null`);
  assert.equal(fs.readFileSync(path.join(installed, 'index.html'), 'utf8'), files['index.html']);
  await webstudio.close();
});
