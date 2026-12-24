// Goal: one reporter says any failure in the person's language (with or without a message reference), as an error that stays until
// dismissed while news still times out; and a burst of errors nothing caught is one toast, without hiding them from the console.
// Method: bundle the real modules, mount the real toast stack in jsdom with mocked timers and a German translator, and raise stray
// errors on a stand-in target with a clock the test sets.
const assert = require('node:assert/strict');
import { test, vi } from 'vite-plus/test';
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { repoPath } = require('../../helpers/sources');
const { installPopupDOM } = require('../../helpers/popupDom');

test('failures are translated, errors stay, and stray errors are said once', async () => {
  const directory = repoPath('node_modules/.stacki-test/error-reporter');
  fs.mkdirSync(directory, { recursive: true });
  const outfile = `${directory}/test.cjs`;
  await esbuild.build({
    stdin: {
      resolveDir: repoPath('src'),
      loader: 'ts',
      contents: `
    export { failureText } from './lib/failureText';
    export { setScreenTranslator } from './lib/i18n/translateErrorText';
    export { reportFailureToast, subscribeErrorToasts } from './ui/errorNotices';
    export { watchStrayErrors, STRAY_ERROR_QUIET_MS } from './ui/strayErrors';
    export { placeToast, TOAST_LIMIT } from './ui/toastNotice';
    export { ToastStack } from './features/notifications/ToastStack';
    export { withReferencedMessage } from '../shared/core/i18n/referencedMessage';
    export { createTranslator } from '../shared/core/i18n/catalog';
    export { messages as english } from '../shared/properties/i18n/messages/en/index';
    export { messages as german } from '../shared/properties/i18n/messages/de/index';
  `,
    },
    outfile,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    logLevel: 'silent',
  });
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    global[key] = key === 'window' ? dom.window : dom.window[key];
  }
  global.IS_REACT_ACT_ENVIRONMENT = true;
  installPopupDOM(window);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const React = require('react');
  const { act } = React;
  const { createRoot } = require('react-dom/client');
  const modules = require(outfile);
  const { failureText, withReferencedMessage } = modules;
  const german = modules.createTranslator({ locale: 'de', catalog: modules.german, fallback: modules.english, onIssue: () => {} });
  const reference = { key: 'git.error.nothingToCommit' };
  const translated = modules.german['git.error.nothingToCommit'];

  // With a reference, every shape is worded in the language on screen; without one, the words are kept as received.
  const wrapped = new Error(`Error invoking remote method 'git:commit': Error: ${withReferencedMessage('Nothing new.', reference)}`);
  assert.equal(failureText(wrapped, german), translated);
  assert.equal(failureText({ ok: false, error: 'Nothing new.', errorRef: reference }, german), translated);
  assert.equal(failureText({ message: 'Nothing new.', messageRef: reference }, german), translated);
  assert.equal(failureText(new Error("Error invoking remote method 'x': Error: EPERM"), german), 'EPERM');
  assert.equal(failureText({ ok: false, error: 'EPERM' }, german), 'EPERM');
  assert.equal(failureText('plain words', german), 'plain words');
  assert.equal(failureText({ error: 'Kept', errorRef: { key: 'no.such.key' } }, german), 'Kept');

  const toasts = [];
  const unsubscribe = modules.subscribeErrorToasts(
    (notice) => toasts.push(notice),
    () => undefined,
  );
  modules.setScreenTranslator(german);
  modules.reportFailureToast(wrapped);
  assert.deepEqual(
    toasts.map((notice) => [notice.kind, notice.message]),
    [['error', translated]],
  );

  // A burst of errors nothing caught is one toast, each is still logged, and after the quiet period the next one is said.
  const target = new window.EventTarget();
  let time = 1000;
  const stop = modules.watchStrayErrors(target, () => time);
  const fail = (message) => target.dispatchEvent(Object.assign(new window.Event('error'), { message, error: new Error(message) }));
  const reject = (reason) => target.dispatchEvent(Object.assign(new window.Event('unhandledrejection'), { reason }));
  fail('ResizeObserver loop completed with undelivered notifications.');
  reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
  assert.equal(toasts.length, 1, 'harmless events say nothing');
  for (let index = 0; index < 50; index += 1) {
    fail(`boom ${index}`);
    reject(new Error(`lost ${index}`));
  }
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1].kind, 'error');
  assert.match(toasts[1].message, /boom 0/);
  assert.equal(logged.mock.calls.length, 100);
  time += modules.STRAY_ERROR_QUIET_MS;
  reject(new Error('later'));
  assert.equal(toasts.length, 3);
  stop();
  fail('after stop');
  assert.equal(toasts.length, 3);
  unsubscribe();

  // News arriving over the limit does not push an error out of the stack.
  let stack = [{ id: 'error', kind: 'error', message: 'Keep me' }];
  for (let index = 0; index < modules.TOAST_LIMIT + 3; index += 1) {
    stack = modules.placeToast(stack, { id: `info-${index}`, kind: 'info', message: `News ${index}` }, { now: {} });
  }
  assert.equal(stack.length, modules.TOAST_LIMIT);
  assert.ok(stack.some((notice) => notice.id === 'error'));

  // On screen: news leaves by itself, an error waits to be dismissed.
  const root = createRoot(document.getElementById('root'));
  const dismissed = [];
  const notices = [
    { id: 'error', kind: 'error', message: 'Failed' },
    { id: 'info', kind: 'info', message: 'Saved' },
  ];
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(() => root.render(React.createElement(modules.ToastStack, { notices, dismiss: (id) => dismissed.push(id) })));
    await act(() => vi.advanceTimersByTime(60_000));
    await act(() => vi.advanceTimersByTime(1000));
    assert.deepEqual(dismissed, ['info']);
    await act(() => document.querySelector('.toast.error .toast-close').click());
    await act(() => vi.advanceTimersByTime(1000));
    assert.deepEqual(dismissed, ['info', 'error']);
  } finally {
    vi.useRealTimers();
    await act(() => root.unmount());
    dom.window.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
