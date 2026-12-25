// Goal: an undo step survives the editor's rest. A page that is let go keeps only data, so each kind of step is taken
// from what records it where that is not a component, sent through JSON and the record's parser, brought back and run
// both ways. The bridge it runs against reads every payload with the channel's own parser.
// Method: the interpreter and the producers bundled through the renderer's bundler (test/helpers/rendererModule.ts),
// over a `window.avb` that records what it was asked.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as StoredStepModule from '../../../shared/ipc/storedStep.ts';
import type { StoredStep } from '../../../shared/ipc/storedStep.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

// What the suite calls of the interpreter. Its module reaches JSX, which the tests' TypeScript project does not read.
interface StoredSteps {
  readonly revivedCommand: (step: StoredStep) => {
    readonly undo: () => unknown;
    readonly redo: () => unknown;
    readonly stored: () => StoredStep;
  };
  readonly setStepContext: (context: {
    readonly translate: (key: string) => string;
    readonly rescan: () => Promise<void>;
    readonly completePropertySave: () => Promise<void>;
    readonly follow: (follow: unknown, direction: string) => Promise<void>;
  }) => void;
}

function isStoredSteps(value: unknown): value is StoredSteps {
  return typeof value === 'object' && value !== null && 'revivedCommand' in value && 'revivedFiles' in value && 'setStepContext' in value;
}
function isStoredStep(value: unknown): value is typeof StoredStepModule {
  return typeof value === 'object' && value !== null && 'parseStoredStep' in value && 'storedRevert' in value;
}

const asked: { readonly method: string; readonly payload: unknown }[] = [];
let answer: (method: string) => unknown = () => ({ ok: true });
const avb = new Proxy(
  { platform: 'linux' },
  {
    get: (target, method): unknown =>
      method === 'platform'
        ? target.platform
        : typeof method === 'string' && method.startsWith('on')
          ? () => () => undefined
          : (payload: unknown) => {
              asked.push({ method: String(method), payload });
              return Promise.resolve(answer(String(method)));
            },
  },
);
Reflect.set(globalThis, 'window', { avb, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true });

const steps = loadRenderer('src/app/model/storedSteps.ts');
const words = loadRenderer('shared/ipc/storedStep.ts');
assert.ok(isStoredSteps(steps), 'the interpreter exports what this test calls');
assert.ok(isStoredStep(words), 'the step words export what this test calls');
const { parseStoredStep, storedRevert, storedCalls, storedCall, foldStored } = words;

const followed: unknown[] = [];
let rescans = 0;
let propertySaves = 0;
steps.setStepContext({
  translate: (key) => key,
  rescan: async () => {
    rescans += 1;
  },
  completePropertySave: async () => {
    propertySaves += 1;
  },
  follow: async (follow, direction) => {
    followed.push([direction, follow]);
  },
});

const TOKEN = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
const NEXT_TOKEN = '7a9619ff-8b86-4011-b42d-00c04fc964ff';
const PROJECT = '/projects/site';

/** The step as a page that replaced this one reads it. */
const crossed = (step: StoredStep): StoredStep => parseStoredStep(JSON.parse(JSON.stringify(step)));

const run = async (step: StoredStep, direction: 'undo' | 'redo'): Promise<{ readonly asked: typeof asked; readonly after: StoredStep }> => {
  asked.length = 0;
  const command = steps.revivedCommand(crossed(step));
  await command[direction]();
  return { asked: [...asked], after: command.stored() };
};

const methods = (entries: typeof asked): string[] => entries.map((entry) => entry.method);

test('a server-held revert is asked in each direction, with what follows it', async () => {
  const follow = { moves: [{ from: 'a.astro', to: 'b.astro' }], back: undefined, forward: undefined };
  const step = storedRevert('page:revertSettings', { token: TOKEN }, follow);
  const before = rescans;
  const undone = await run(step, 'undo');
  assert.deepEqual(methods(undone.asked), ['revertPageSettings']);
  assert.match(JSON.stringify(undone.asked[0]?.payload), /"direction":"undo"/);
  assert.equal(rescans, before + 1, 'the scan is read again');
  assert.deepEqual(followed.at(-1), ['undo', follow]);
  assert.match(JSON.stringify((await run(step, 'redo')).asked[0]?.payload), /"direction":"redo"/);
});

test('a refused call fails the step with the refusal’s words', async () => {
  answer = () => ({ ok: false, error: { message: 'changed since' } });
  await assert.rejects(run(storedRevert('component:revertRename', { token: TOKEN }), 'undo'), /changed since/);
  answer = () => ({ ok: true, value: { applied: false, reason: 'storage is full' } });
  const write = storedCall('apps:storageSet', { projectPath: PROJECT, id: 'demo-app', scope: 'project', key: 'k', value: 'v', writer: TOKEN });
  await assert.rejects(run(storedCalls([write], [write]), 'undo'), /storage is full/);
  answer = () => ({ ok: true });
});

test('a burst is undone as its first step was and redone as its last was', async () => {
  const write = (css: string, base: string) => storedCall('style:writeFile', { filePath: `${PROJECT}/a.css`, css, base });
  const first = storedCalls([write('one', 'two')], [write('two', 'one')]);
  const second = storedCalls([write('two', 'three')], [write('three', 'two')]);
  const third = storedCalls([write('three', 'four')], [write('four', 'three')]);
  const burst = foldStored(foldStored(first, second), third);
  assert.deepEqual(burst, { kind: 'folded', first, last: third }, 'a long burst stays two steps deep');
  assert.match(JSON.stringify((await run(burst, 'undo')).asked), /"css":"one"/);
  assert.match(JSON.stringify((await run(burst, 'redo')).asked), /"css":"four"/);
});

test('a property batch carries the token the last direction answered', async () => {
  answer = () => ({ ok: true, value: { undo: NEXT_TOKEN } });
  const before = propertySaves;
  const undone = await run({ kind: 'propertyBatch', token: TOKEN }, 'undo');
  assert.deepEqual(methods(undone.asked), ['revertComponentProperties']);
  assert.deepEqual(undone.after, { kind: 'propertyBatch', token: NEXT_TOKEN });
  assert.equal(propertySaves, before + 1);
  answer = () => ({ ok: true });
});

test('a source file is written only while it holds the step’s other side', async () => {
  let text = 'after';
  answer = (method) => (method === 'readSourceText' ? { ok: true, text } : { ok: true });
  const step: StoredStep = { kind: 'sourceText', projectPath: PROJECT, rel: 'src/data/a.ts', before: 'before', after: 'after' };
  assert.deepEqual(methods((await run(step, 'undo')).asked), ['readSourceText', 'writeSourceText']);
  text = 'somebody else’s';
  await assert.rejects(run(step, 'undo'), /changed on disk/);
  answer = () => ({ ok: true });
});

test('a data record that names no known kind or channel is refused', () => {
  assert.throws(() => parseStoredStep({ kind: 'calls', undo: [{ channel: 'terminal:create', payload: {} }], redo: [] }), /not a channel/);
  assert.throws(() => parseStoredStep({ kind: 'anything' }), /unknown kind/);
});

test('a step of every other kind crosses JSON unchanged', () => {
  const every: StoredStep[] = [
    { kind: 'componentRemoval', projectPath: PROJECT, target: { kind: 'component', path: 'src/components/A.astro' }, token: TOKEN },
    {
      kind: 'componentDuplicate',
      projectPath: PROJECT,
      target: { kind: 'component', path: 'src/components/A.astro' },
      copy: { kind: 'component', path: 'src/components/B.astro' },
    },
    { kind: 'createdComponent', projectPath: PROJECT, input: { name: 'A' }, path: '/p/A.astro', rel: 'A.astro', folders: [], checksum: 'x', onDisk: true },
    { kind: 'movedSheets', sheets: [{ path: '/p/a.css', rel: 'a.css', before: 'a', after: 'b' }] },
    { kind: 'hunks', files: [{ path: '/p/a.astro', applied: [{ checksum: 'x', inverse: [] }] }] },
    { kind: 'breakpoints', projectPath: PROJECT, before: 'a', after: 'b', journalId: undefined },
    { kind: 'contentField', projectPath: PROJECT, collection: 'blog', id: 'one', file: 'one.md', fields: ['title'], before: 'a', after: 'b' },
    { kind: 'dynamicData', projectPath: PROJECT, rel: 'a.json', name: 'title', file: 'a.json', pointer: ['items', 0], undo: [], redo: [] },
    { kind: 'pinRemoval', projectPath: PROJECT, pin: { id: 'p1' }, images: [['i1', 'AAAA']] },
  ];
  for (const step of every) {
    const read = crossed({ kind: 'sequence', first: step, second: step });
    assert.deepEqual(JSON.parse(JSON.stringify(read)), JSON.parse(JSON.stringify({ kind: 'sequence', first: step, second: step })), step.kind);
  }
});
