// Goal: run native Desktop editor tests without touching personal projects or settings.
// Method: start the built headless server (dist/electron/serve.js) on a disposable project with a data folder of its
// own and its secret key in a file, on a port the system gives, and open its launch link in Playwright's Chromium (or
// CHROME_PATH). The project opens at start, so no folder picker is needed. Real editor, channels, filesystem, and
// Astro code still run; there is no Electron.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { browserPath } from './browserPath';

/** How long the server may take to print its ready line: a cold start on a loaded machine is well inside it. */
const READY_MS_MAX = 60_000;

export async function startDesktopFixture(source: string, component?: string) {
  const repository = path.resolve('..');
  // macOS aliases /var and /tmp. Use the same physical root as project confinement.
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'webstudio-desktop-input-')));
  const project = path.join(directory, 'project');
  let server: ChildProcess | undefined;
  try {
    await prepareProject(project, source, component);
    const environment = Object.fromEntries(
      Object.entries(process.env)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .filter(([name]) => !['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL'].includes(name)),
    );
    server = spawn(
      process.execPath,
      [path.join(repository, 'dist/electron/serve.js'), project, `--user-data=${path.join(directory, 'user')}`, '--secret-key=file', '--port=0'],
      { cwd: repository, env: environment, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const url = await readyLink(server);
    const browser = await chromium.launch({ executablePath: browserPath(), headless: true });
    const page: Page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', (error) => console.error('Desktop browser error:', error.message));
    await page.goto(url);
    const running = server;
    return {
      page,
      project,
      async stop() {
        await browser.close();
        running.kill('SIGTERM');
        await new Promise<void>((resolve) => (running.exitCode === null ? running.once('exit', () => resolve()) : resolve()));
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    server?.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** The launch link from the server's ready line (desktop/bridge/launchProtocol.ts); fails when the server ends first or takes too long. */
function readyLink(server: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let printed = '';
    const timer = setTimeout(() => reject(new Error('The Desktop server printed no ready line')), READY_MS_MAX);
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The Desktop server ended before it was ready (code ${String(code)})`));
    });
    server.stdout?.on('data', (chunk: Buffer) => {
      printed += chunk.toString('utf8');
      const line = printed.split('\n').find((candidate) => candidate.includes('"webstudio-ready"'));
      if (line === undefined) {
        return;
      }
      clearTimeout(timer);
      const ready: unknown = JSON.parse(line);
      const url: unknown = typeof ready === 'object' && ready !== null ? Reflect.get(ready, 'url') : undefined;
      assert.ok(typeof url === 'string', 'The ready line names the launch link');
      resolve(url);
    });
  });
}

async function prepareProject(project: string, source: string, component: string | undefined) {
  await mkdir(path.join(project, 'src/pages'), { recursive: true });
  await writeFile(
    path.join(project, 'package.json'),
    JSON.stringify({
      name: 'desktop-input-fixture',
      type: 'module',
      scripts: { dev: 'astro dev' },
      dependencies: { astro: '7.3.8' },
    }),
  );
  await writeFile(path.join(project, 'astro.config.mjs'), 'export default { devToolbar: { enabled: false } };');
  await writeFile(path.join(project, 'src/pages/index.astro'), source);
  if (component !== undefined) {
    await mkdir(path.join(project, 'src/components'), { recursive: true });
    await writeFile(path.join(project, 'src/components/Card.astro'), component);
  }
  await prepareDependencies(project);
}

async function prepareDependencies(project: string) {
  const source = path.resolve('node_modules');
  const target = path.join(project, 'node_modules');
  await mkdir(target);
  const names = await readdir(source);
  assert.ok(names.length < 2000, 'The fixture dependency listing is bounded');
  // Desktop writes its project-relative preview config inside node_modules.
  // Linking that entire directory sends the config into the shared dependencies,
  // where its relative import cannot find this fixture's Astro config.
  for (const name of names) {
    if (name === '.bin' || !name.startsWith('.')) {
      await symlink(path.join(source, name), path.join(target, name), 'dir');
    }
  }
}
