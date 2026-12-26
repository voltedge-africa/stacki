// Goal: closing a project leaves nothing of it in the server: no watcher, and no file list, text or answer kept for it.
// Method: the real services through the server harness. Project A is opened, watched and asked what fills its caches;
// it is closed; project B is opened. What the services say they hold (`heldForProject`) is read before and after.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { onTestFinished, test } from 'vite-plus/test';
import { serverHarness } from '../../helpers/serverHarness.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';

function makeProject(root: string, name: string): string {
  const project = path.join(root, name);
  fs.mkdirSync(path.join(project, 'src', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name, dependencies: { astro: '*' } }));
  fs.writeFileSync(
    path.join(project, 'src', 'pages', 'index.astro'),
    '<main class="wide">Hello</main>\n<style>\n  @media (max-width: 600px) { .wide { width: 100%; } }\n</style>\n',
  );
  return fs.realpathSync(project);
}

test('a closed project leaves no watcher and nothing kept, and the next one starts with nothing of it', async () => {
  const root = longTemporaryFolder('webstudio-project-close-');
  const first = makeProject(root, 'first');
  const second = makeProject(root, 'second');
  const harness = serverHarness(path.join(root, 'data'));
  onTestFinished(async () => {
    harness.dispose();
    await harness.stopped();
  });
  const held = (): Readonly<Record<string, number>> => harness.services.heldForProject();
  const kept = (): readonly string[] =>
    Object.entries(held())
      .filter(([, size]) => size > 0)
      .map(([name]) => name)
      .sort();

  await harness.invoke('project:scan', first);
  await harness.invoke('watch:start', first);
  await harness.invoke('breakpointSync:usage', { projectPath: first, breakpoints: [{ id: 'small', direction: 'down', value: 600, unit: 'px' }] });
  await harness.invoke('ai:mentions', { projectPath: first, query: '', kinds: [] });
  assert.deepEqual(kept(), ['breakpoints', 'mentions', 'watchers']);

  await harness.invoke('project:close');
  assert.deepEqual(kept(), []);
  assert.equal(harness.calls().reloads, 1, 'the page starts over, and its own caches with it');

  await harness.invoke('project:scan', second);
  assert.deepEqual(kept(), [], 'opening the next project brings nothing of the last back');
});
