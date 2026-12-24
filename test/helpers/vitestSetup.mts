// Loaded into every Vitest suite before it (scripts/gate/testConfig.mts). A test that fakes a timer or
// spies on a method gives it back when it ends, so the next test in the file starts on the real one.
import { afterEach, vi } from 'vite-plus/test';
import './browserGlobals.ts';

// Vitest describes itself to the code under test through the environment, and every process a suite
// starts inherits it: an Astro build would see NODE_ENV=test, and the app would think a test owned it.
// The suites test what users run, so they see the environment the gate was started with.
for (const name of ['TEST', 'VITEST', 'VITEST_MODE', 'VITEST_POOL_ID', 'VITEST_WORKER_ID', 'NODE_ENV', 'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL', 'FORCE_TTY']) {
  delete process.env[name];
}

// A suite puts jsdom's navigator where the app looks for it. Node's own is a getter with no setter, which a
// module (strict code, as a suite now is) may not assign to.
Object.defineProperty(globalThis, 'navigator', { value: globalThis.navigator, configurable: true, enumerable: true, writable: true });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
