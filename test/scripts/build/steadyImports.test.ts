// Goal: a part of the renderer that did not come is asked for again, a few times and no more, and what comes in the end
// is what the import gives; the helper of Vite's this changes is still the one it expects.
// Method: the changed helper as a module, around a stand-in that fails as often as it is told; and Vite's real helper,
// as this repository's Vite would build it, handed to the same function. The browser suite
// (test/electron/http/browserParity.test.ts) opens a project whose files each fail once.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { build } from 'vite-plus';
import { steadyImports, withRetries } from '../../../scripts/build/steadyImports.mts';

type Load = (made: () => Promise<unknown>) => Promise<unknown>;

/** The helper around a stand-in for Vite's function, which only calls what it is given. */
async function helper(): Promise<Load> {
  const loaded: unknown = await import(`data:text/javascript,${encodeURIComponent(withRetries('export const __vitePreload = (made) => made();'))}`);
  const load: unknown = typeof loaded === 'object' && loaded !== null ? Reflect.get(loaded, '__vitePreload') : undefined;
  assert.ok(typeof load === 'function');
  return (made) => Promise.resolve(Reflect.apply(load, undefined, [made]));
}

/** An import that fails `times` times first. */
function failing(times: number): { readonly made: () => Promise<string>; readonly asked: () => number } {
  let asked = 0;
  return {
    asked: () => asked,
    made: () => {
      asked += 1;
      return asked <= times ? Promise.reject(new Error(`no answer ${String(asked)}`)) : Promise.resolve('the module');
    },
  };
}

test('what comes at once is asked for once, and what fails is asked for again', async () => {
  const load = await helper();
  for (const times of [0, 1, 2]) {
    const wanted = failing(times);
    assert.equal(await load(wanted.made), 'the module');
    assert.equal(wanted.asked(), times + 1);
  }
});

test('what never comes fails with the last answer', async () => {
  const load = await helper();
  const gone = failing(100);
  await assert.rejects(load(gone.made), /no answer 3/);
  assert.equal(gone.asked(), 3);
});

test('Vite’s own helper is found and changed, once, in a build', async () => {
  const entry = 'virtual:entry';
  const part = 'virtual:part';
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false, rollupOptions: { input: entry } },
    plugins: [
      {
        name: 'suite-modules',
        resolveId: (id) => (id === entry || id === part ? id : undefined),
        load: (id) => (id === entry ? `import(${JSON.stringify(part)}).then(console.log)` : id === part ? 'export const text = "part"' : undefined),
      },
      steadyImports,
    ],
  });
  assert.ok(JSON.stringify(built).includes('return loadOnce(...asked)'), 'the build’s import goes through the tries');
});
