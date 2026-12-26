// Goal: the three processes the app starts today run unchanged through `nodeUtility`, and it ends as Electron's do:
// a hang can be killed, a lost parent takes its children with it, and a message to one that has gone is nothing.
// Method: real processes. The app's own font reader, Prettier and code intelligence scripts are started through their
// own call sites with `nodeUtility` in Electron's place; small scripts written per test show the rest.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { nodeUtility, type UtilityChild, type UtilityForkOptions } from '#dist/electron/host/node/utilityFork.js';
import { formatInUtilityProcess } from '#dist/electron/lib/codeFormat/projectPrettier.js';
import { intelligenceProcess } from '#dist/electron/lib/codeIntel/utilityChild.js';
import { processFontReader } from '#dist/electron/project/fonts/fontReader.js';
import { utilityReaderChild } from '#dist/electron/project/fonts/fontReaderUtility.js';
import { record } from '#dist/shared/core/boundary.js';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';
import { repoPath } from '../../../helpers/sources.ts';
import { waitFor } from '../../../helpers/waitFor.mts';

function folder(context: TestContext, files: Readonly<Record<string, string>> = {}): string {
  const made = longTemporaryFolder('webstudio-utility-');
  context.onTestFinished(() => fs.rmSync(made, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(made, name), text);
  }
  return made;
}

function start(context: TestContext, script: string, options: UtilityForkOptions = {}): UtilityChild {
  const child = nodeUtility.fork(path.join(folder(context, { 'child.cjs': script }), 'child.cjs'), ['first', 'second'], { stdio: 'ignore', ...options });
  context.onTestFinished(() => {
    child.kill();
  });
  return child;
}

const nextMessage = (child: UtilityChild): Promise<unknown> =>
  new Promise((resolve, reject) => {
    child.on('message', resolve);
    child.once('exit', (code) => reject(new Error(`It ended with ${code} before it answered`)));
  });
const exit = (child: UtilityChild): Promise<number> => new Promise((resolve) => child.once('exit', resolve));

const isRunning = (processId: number): boolean => {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
};

const ECHO = `process.parentPort.on('message', (event) => process.parentPort.postMessage(event.data));`;

test('messages arrive as themselves both ways, from the first one on', async (context) => {
  // The script listens late; what was sent before then has waited.
  const child = start(context, `setImmediate(() => setImmediate(() => { ${ECHO} }));`);
  const sent = { bytes: new Uint8Array([1, 2, 3]), when: new Date(5), map: new Map([['a', undefined]]), text: 'é' };
  child.postMessage(sent);
  const received = await nextMessage(child);
  assert.deepEqual(received, sent);
  assert.equal(record(received)['bytes'] instanceof Uint8Array, true);
});

test('the script has its folder, arguments, environment, title and heap limit', async (context) => {
  const script = `
    const v8 = require('node:v8');
    process.parentPort.postMessage({
      cwd: process.cwd(), args: process.argv.slice(2), given: process.env.GIVEN, leaked: process.env.WEBSTUDIO_SERVICE_NAME ?? 'none',
      arenas: process.env.MALLOC_ARENA_MAX ?? 'none', blocks: process.env.MALLOC_MMAP_THRESHOLD_ ?? 'none',
      title: process.title, heapMegabytes: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576),
    });
    process.parentPort.on('message', () => undefined);`;
  const cwd = folder(context);
  const child = start(context, script, {
    serviceName: 'Webstudio test',
    cwd,
    env: { ...process.env, GIVEN: 'yes', MALLOC_ARENA_MAX: '8', MALLOC_MMAP_THRESHOLD_: '' },
    execArgv: ['--js-flags=--max-old-space-size=96 --stack-trace-limit=5'],
  });
  const told = record(await nextMessage(child));
  assert.equal(told['cwd'], cwd);
  assert.deepEqual(told['args'], ['first', 'second']);
  assert.equal(told['given'], 'yes');
  assert.equal(told['leaked'], 'none');
  assert.equal(told['title'], 'Webstudio test');
  // The server's allocator settings, on Linux, and never over one the environment sets.
  assert.equal(told['arenas'], '8');
  assert.equal(told['blocks'], process.platform === 'linux' ? '32768' : '');
  // V8 adds its young generation to the number it is given.
  const { heapMegabytes } = told;
  assert.equal(typeof heapMegabytes === 'number' && heapMegabytes >= 96 && heapMegabytes < 400, true, String(heapMegabytes));
});

test('output is given to the caller when it asks for a pipe', async (context) => {
  const child = start(context, `process.stdout.write('out', () => process.stderr.write('err', () => process.exit()));`, { stdio: 'pipe' });
  const read = async (stream: NodeJS.ReadableStream | undefined): Promise<string> => {
    let text = '';
    for await (const chunk of stream ?? []) {
      text += String(chunk);
    }
    return text;
  };
  assert.deepEqual(await Promise.all([read(child.stdout), read(child.stderr)]), ['out', 'err']);
  assert.equal(start(context, '').stdout, undefined);
});

test('it ends by itself, by a kill that a busy loop cannot ignore, and by not starting at all', async (context) => {
  assert.equal(await exit(start(context, 'process.exit(7);')), 7);
  const busy = start(context, `process.on('SIGTERM', () => undefined); process.parentPort.postMessage('ready'); for (;;) {}`);
  await nextMessage(busy);
  const ended = exit(busy);
  assert.equal(busy.kill(), true);
  if (process.platform !== 'win32') {
    assert.equal(await ended, 128 + 9);
  }
  await ended;
  assert.equal(busy.kill(), false);
  busy.postMessage('nobody is there');
  const missing = nodeUtility.fork(path.join(folder(context), 'child.cjs'), [], { stdio: 'ignore', cwd: path.join(folder(context), 'missing') });
  assert.notEqual(await exit(missing), 0);
});

test('children end when the server that started them is killed', async (context) => {
  const files = folder(context, {
    'child.cjs': ECHO,
    'server.cjs': `
      const { nodeUtility } = require(${JSON.stringify(repoPath('dist/electron/host/node/utilityFork.js'))});
      const child = nodeUtility.fork(${JSON.stringify('CHILD')}.replace('CHILD', require('node:path').join(__dirname, 'child.cjs')), [], { stdio: 'ignore' });
      child.on('message', () => console.log(child.pid));
      child.postMessage('hello');`,
  });
  const server = spawn(process.execPath, [path.join(files, 'server.cjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
  const childId = await new Promise<number>((resolve) => {
    server.stdout.once('data', (data) => resolve(Number(String(data).trim())));
  });
  assert.equal(isRunning(childId), true);
  server.kill('SIGKILL');
  await waitFor({ what: 'the child to end', read: () => isRunning(childId), until: (running) => !running });
});

test('the app’s font reader runs in it', async () => {
  let child: ReturnType<typeof utilityReaderChild> | undefined;
  const reader = processFontReader({ timeoutMs: 20_000 }, () => (child = utilityReaderChild(nodeUtility)));
  assert.deepEqual(await reader(new Uint8Array([1, 2, 3, 4])), await reader(new Uint8Array([1, 2, 3, 4])));
  assert.notEqual((await reader(new Uint8Array(64))).kind, 'timeout');
  child?.kill();
});

test('the project’s Prettier runs in it', async (context) => {
  const root = folder(context, { 'package.json': '{"devDependencies":{"prettier":"^3"}}', '.prettierrc': '{"semi":false}' });
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.symlinkSync(repoPath('node_modules/prettier'), path.join(root, 'node_modules/prettier'), 'junction');
  const reply = await formatInUtilityProcess(nodeUtility, { root, file: path.join(root, 'a.js'), text: 'const a = 1;' });
  assert.deepEqual(reply, { kind: 'formatted', text: 'const a = 1\n' });
});

test('the code editor’s intelligence runs in it', async (context) => {
  const child = intelligenceProcess(nodeUtility);
  context.onTestFinished(() => child.kill());
  const answered = new Promise<unknown>((resolve, reject) => {
    child.onMessage(resolve);
    child.onExit(() => reject(new Error('The intelligence process ended before it answered')));
  });
  // A request it cannot read is answered too, as "unavailable": what is shown here is that it runs and answers.
  child.post({ id: 1, request: {} });
  assert.equal(record(await answered)['id'], 1);
});
