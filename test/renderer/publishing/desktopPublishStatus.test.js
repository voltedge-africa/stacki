// Goal: publishing progress is honest, completion is clear, and partial failures remain visible,
// and Desktop and Studio show it through one shared popup that renders their steps the same way.
// Method: render the shared popup with each backend state and inspect progress and result controls;
// render Studio's job stages through Studio's mapping into that same popup and compare the markup.
// A failure and a host note are toasts (owner rule: nothing is
// appended into the popup), so those cases read the captured toasts and check the popup holds no alert or note node.
import { test, vi } from 'vite-plus/test';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources');
const { toastMessages } = require('../../helpers/toastCapture');
const { waitFor } = require('../../helpers/waitFor');
const React = require('react');
const { act } = React;

// Studio imports shared code from its assembled vendor tree; in this repository that tree is the root.
const vendoredStacki = {
  name: 'vendored-stacki',
  setup(build) {
    build.onResolve({ filter: /\/vendor\/stacki\// }, (args) => ({
      path: path.join(ROOT, args.path.slice(args.path.indexOf('/vendor/stacki/') + '/vendor/stacki/'.length)) + '.ts',
    }));
  },
};

async function bundle(entry, name) {
  const output = repoPath(`node_modules/.stacki-test/${name}.cjs`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  await build({
    entryPoints: [repoPath(entry)],
    absWorkingDir: ROOT,
    outfile: output,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    logLevel: 'silent',
    inject: [repoPath('test/helpers/toastCaptureEntry.js')],
    loader: { '.css': 'empty' },
    plugins: [vendoredStacki],
  });
  delete require.cache[output];
  return require(output);
}

const COMPONENTS = {
  PublishStatus: ['src/features/publishing/PublishStatus.tsx', 'publish-status'],
  DesktopPublishButton: ['src/app/shell/DesktopPublishButton.tsx', 'desktop-publish-button'],
  BackgroundPublish: ['src/features/publishing/BackgroundPublish.tsx', 'background-publish'],
};

async function fixture(context, component = 'PublishStatus') {
  const [entry, name] = COMPONENTS[component];
  const Component = (await bundle(entry, name))[component];
  globalThis.stackiCapturedToasts = [];
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  require('../../helpers/popupDom').installPopupDOM(dom.window);
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  context.onTestFinished(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  return (input) =>
    act(async () =>
      root.render(React.createElement(Component, component === 'PublishStatus' ? { close() {}, ...('state' in input ? input : { state: input }) } : input)),
    );
}

async function desktopFixture(context, dirty) {
  const render = await fixture(context, 'DesktopPublishButton');
  const starts = [];
  const order = [];
  window.avb = {
    projectMetadata: async () => ({ ok: true, value: {} }),
    publishAvailability: async () => ({ github: 'pending', hosting: 'unconfigured' }),
    publishState: async () => ({ kind: 'idle' }),
    publishStart: async (input) => {
      starts.push(input);
      return { kind: 'done', github: true, hosting: false };
    },
    gitInfo: async () => {
      order.push('checked');
      return {
        isRepo: true,
        branch: 'main',
        branches: ['main'],
        dirty,
        ahead: 1,
        parked: [],
        remote: 'https://github.com/example/website.git',
      };
    },
    onFsChanged: () => () => {},
    onAssetsChanged: () => () => {},
    onCmsChanged: () => () => {},
    onCssChanged: () => () => {},
  };
  return {
    starts,
    order,
    show: () =>
      render({
        projectPath: '/project',
        flushSave: async () => order.push('saved'),
        refresh: async () => {},
        saveState: undefined,
        repository: undefined,
      }),
  };
}

async function clickGitHubPush() {
  await act(async () => document.querySelector('[aria-label="More publish options"]').click());
  await act(async () => document.querySelector('.stacki-publish-github > button').click());
}

test('Dirty changes prompt after saving and use the entered message', async (context) => {
  const view = await desktopFixture(context, true);
  await view.show();
  await clickGitHubPush();
  // The branch gate reads git first (nothing is saved or sent before the person knows which branch this is), then the publish saves and checks as before.
  assert.deepEqual(view.order, ['checked', 'saved', 'checked']);
  assert.equal(view.starts.length, 0);
  assert.equal(document.querySelector('.publish-commit-message button[type="submit"]').disabled, true);
  const input = document.querySelector('.publish-commit-message textarea');
  await act(async () => {
    input.value = 'Update homepage heading';
    require('react-dom/test-utils').Simulate.change(input);
  });
  await act(async () => document.querySelector('.publish-commit-message form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
  assert.deepEqual(view.starts, [
    {
      projectPath: '/project',
      target: 'github',
      commitMessage: 'Update homepage heading',
    },
  ]);
});

test('Already committed changes push directly without prompting', async (context) => {
  const view = await desktopFixture(context, false);
  await view.show();
  await clickGitHubPush();
  assert.deepEqual(view.starts, [{ projectPath: '/project', target: 'github' }]);
  assert.equal(document.querySelector('.publish-commit-message') === null, true);
});

test('Cancelling the message prompt never starts publishing', async (context) => {
  const view = await desktopFixture(context, true);
  await view.show();
  await clickGitHubPush();
  await act(async () => document.querySelector('.publish-commit-message button[type="button"]').click());
  assert.equal(view.starts.length, 0);
});

test('Progress follows completed stages and cannot be dismissed mid-publish', async (context) => {
  const show = await fixture(context);
  await show({ kind: 'running', step: 'Preparing publish…' });
  assert.equal(document.querySelector('progress').hasAttribute('value'), false);
  assert.equal(document.querySelector('dialog').open, true);
  assert.equal(document.querySelector('.modal-footer button') === null, true);
  await show({ kind: 'running', step: 'Building website', progress: { completed: 1, total: 4 } });
  assert.equal(document.querySelector('progress').value, 1);
  assert.equal(document.querySelector('progress').max, 4);
  assert.match(document.body.textContent, /Step 2 of 4/);
  const cancel = new window.Event('cancel', { cancelable: true });
  document.querySelector('dialog').dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(document.querySelector('dialog').open, true);
});

test('Success shows only completed destinations and a Done action', async (context) => {
  const show = await fixture(context);
  await show({ kind: 'done', github: true, hosting: false });
  assert.match(document.body.textContent, /Published successfully/);
  assert.match(document.body.textContent, /Changes pushed to GitHub/);
  assert.doesNotMatch(document.body.textContent, /Hosting deployment completed/);
  assert.equal(document.querySelector('.modal-footer button').textContent, 'Done');
  assert.equal(document.querySelector('progress') === null, true);
  await show({ kind: 'done', github: true, hosting: true });
  assert.match(document.body.textContent, /Hosting deployment completed/);
});

test('A failed deployment retains the confirmed GitHub result', async (context) => {
  const show = await fixture(context);
  await show({ kind: 'failed', message: 'Hosting is unavailable', github: true, hosting: false });
  assert.match(document.body.textContent, /Publish needs attention/);
  assert.equal(toastMessages(), 'Hosting is unavailable');
  assert.equal(document.querySelector('[role="alert"]') ?? undefined, undefined, 'the sentence is not a paragraph in the popup');
  assert.match(document.body.textContent, /Changes pushed to GitHub/);
  assert.doesNotMatch(document.body.textContent, /Hosting deployment completed/);
  assert.equal(document.querySelector('.modal-footer button').textContent, 'Close');
});

const SETUP_NEEDED = {
  kind: 'failed',
  message: 'This site isn’t set up for Cloudflare Workers yet.',
  messageRef: { key: 'publish.worker.setup.needed' },
  github: false,
  hosting: false,
};

test('A site not set up for Workers says so in one line and offers the fix as the primary button', async (context) => {
  const show = await fixture(context);
  let release;
  const runs = [];
  const setUpWorker = () => {
    runs.push('run');
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  await show({ state: SETUP_NEEDED, setUpWorker });
  assert.match(document.body.textContent, /Publish needs attention/);
  const lines = [...document.querySelectorAll('.publish-status-body p')].map((line) => line.textContent);
  assert.deepEqual(lines, ['This site isn’t set up for Cloudflare Workers yet.']);
  assert.equal(toastMessages(), '', 'the missing setup is the dialog’s line, not also a toast');
  const buttons = [...document.querySelectorAll('.modal-footer button')];
  assert.deepEqual(
    buttons.map((button) => button.textContent),
    ['Close', 'Set up Cloudflare'],
  );
  const fix = buttons[1];
  assert.ok(fix.classList.contains('primary'));
  await act(async () => fix.click());
  assert.equal(fix.getAttribute('aria-busy'), 'true');
  assert.ok(fix.querySelector('.mini-spinner'), 'setup shows a spinner in the button, not a line of text');
  assert.equal(fix.disabled, false, 'the button keeps its blue fill while it works');
  await act(async () => fix.click());
  assert.deepEqual(runs, ['run'], 'a second click while setup runs does nothing');
  assert.equal(buttons[0].disabled, true);
  await act(async () => release());
  assert.equal(fix.getAttribute('aria-busy'), 'false');
});

test('Without a host that can set the site up, the line stays and Close is the only action', async (context) => {
  const show = await fixture(context);
  await show(SETUP_NEEDED);
  assert.match(document.body.textContent, /isn’t set up for Cloudflare Workers yet/);
  assert.deepEqual(
    [...document.querySelectorAll('.modal-footer button')].map((button) => button.textContent),
    ['Close'],
  );
});

test('Desktop’s fix runs the same Worker setup for the saved Worker, then offers to publish again', async (context) => {
  const view = await desktopFixture(context, false);
  const setups = [];
  const writes = [];
  const saved =
    JSON.stringify(
      {
        version: 1,
        defaultTarget: 'hosting',
        githubAccount: '',
        hosting: { provider: 'cloudflare-workers', accountId: 'account', project: 'my-site' },
        buildScript: 'build',
        beforePublish: [],
        afterPublish: [],
      },
      undefined,
      2,
    ) + '\n';
  window.avb.projectMetadata = async () => ({ ok: true, value: { source: saved } });
  window.avb.writeProjectMetadata = async ({ write }) => {
    writes.push(write);
    return { ok: true, value: { source: write.source } };
  };
  window.avb.publishStart = async (input) => {
    view.starts.push(input);
    return { ...SETUP_NEEDED, run: 3 };
  };
  const dismissed = [];
  window.avb.publishDismiss = async (input) => {
    dismissed.push(input);
    return { kind: 'idle' };
  };
  window.avb.setUpPublishWorker = async (input) => {
    setups.push(input);
    return { kind: 'ready', hosting: { provider: 'cloudflare-workers', ...input.worker } };
  };
  await view.show();
  await act(async () => document.querySelector('[aria-label="More publish options"]').click());
  const hosting = document.querySelector('.stacki-publish-hosting > button');
  await act(async () => hosting.click());
  const fix = [...document.querySelectorAll('.modal-footer button')].find((button) => button.textContent === 'Set up Cloudflare');
  assert.ok(fix, 'the failed publish offers the fix');
  await act(async () => fix.click());
  assert.deepEqual(setups, [{ projectPath: '/project', worker: { accountId: 'account', project: 'my-site' } }]);
  assert.deepEqual(dismissed, [{ run: 3 }], 'the old failure does not come back');
  assert.equal(writes.length, 0, 'the saved Worker is already the destination');
  assert.equal(document.querySelector('.publish-status') ?? undefined, undefined, 'success closes the dialog');
  assert.match(toastMessages(), /Cloudflare is set up/);
});

// Studio's job stages, in the order a deployed run reports them, through Studio's own mapping.
const STUDIO_RUN = [
  { kind: 'building', id: 'run' },
  { kind: 'building', id: 'run', stage: 'preparing' },
  { kind: 'building', id: 'run', stage: 'building' },
  { kind: 'building', id: 'run', stage: 'committing' },
  { kind: 'building', id: 'run', stage: 'cleanup', deployment: 'pending' },
  { kind: 'building', id: 'run', stage: 'deploying', deployment: 'pending' },
];

function studioView() {
  return bundle('studio/src/features/publishing/publishStatusView.ts', 'studio-publish-status-view');
}

test('Studio stages render as the same popup steps Desktop shows', async (context) => {
  const show = await fixture(context);
  const { publishStatusView } = await studioView();
  const { parseDesktopPublishState } = await bundle('shared/properties/publishState.ts', 'publish-state');
  const steps = [];
  for (const stage of STUDIO_RUN) {
    const view = publishStatusView(stage, 'running');
    // The popup accepts only the shared contract; Studio's mapping must produce it exactly.
    assert.deepEqual(parseDesktopPublishState(view.state), view.state);
    await show({ state: view.state, runningNote: 'Publishing continues if you switch tabs.' });
    assert.equal(document.querySelector('dialog').open, true);
    assert.equal(document.querySelector('.modal-footer button') === null, true, 'A running publish cannot be dismissed');
    steps.push([document.querySelector('[role="status"]').textContent, document.querySelector('small').textContent]);
  }
  assert.deepEqual(steps, [
    ['Preparing publish…', 'Preparing your project'],
    ['Preparing files…', 'Step 1 of 4'],
    ['Building website…', 'Step 2 of 4'],
    ['Saving to GitHub…', 'Step 3 of 4'],
    ['Cleaning up storage…', 'Step 4 of 5'],
    ['Deploying live website…', 'Step 5 of 5'],
  ]);
});

test('Studio results use the shared success, review and failure states', async (context) => {
  const show = await fixture(context);
  const { publishStatusView, PUBLISH_INTERRUPTED_MESSAGE } = await studioView();
  const live = publishStatusView({ kind: 'committed', id: 'run', sha: 'a', url: 'https://example.com', deployment: 'live' }, 'running');
  assert.deepEqual(live, { state: { kind: 'done', github: true, hosting: true } });
  await show(live);
  assert.match(document.body.textContent, /Published successfully/);
  assert.match(document.body.textContent, /Hosting deployment completed/);
  assert.equal(toastMessages(), '', 'a live deployment has nothing to add');
  const pending = publishStatusView({ kind: 'committed', id: 'run', sha: 'a', url: 'https://example.com', deployment: 'pending' }, 'running');
  assert.deepEqual(pending.state, { kind: 'done', github: true, hosting: false });
  await show(pending);
  assert.match(toastMessages(), /Deployment is still unconfirmed/);
  assert.equal(document.querySelector('.publish-status-note') ?? undefined, undefined);
  const hostingOnly = publishStatusView(
    { kind: 'committed', id: 'run', sha: 'a', url: 'https://example.com', github: 'skipped', deployment: 'live' },
    'running',
  );
  assert.deepEqual(hostingOnly.state, { kind: 'done', github: false, hosting: true });
  const failed = publishStatusView({ kind: 'failed', id: 'run', message: 'Build failed' }, 'interrupted');
  await show(failed);
  assert.match(toastMessages(), /Build failed/);
  assert.equal(document.querySelector('.modal-footer button').textContent, 'Close');
  assert.deepEqual(publishStatusView(undefined, 'interrupted').state.message, PUBLISH_INTERRUPTED_MESSAGE);
  assert.equal(publishStatusView({ kind: 'failed', id: 'run', message: 'Build failed' }, 'running').state.kind, 'failed');
  const review = publishStatusView({ kind: 'review-open', id: 'run', sha: 'a'.repeat(40), branch: 'b', url: 'https://github.com/o/r/pull/1' }, 'running');
  assert.deepEqual(review.state, { kind: 'review-open', sha: 'a'.repeat(40), branch: 'b', url: 'https://github.com/o/r/pull/1' });
  await show(review);
  assert.match(document.body.textContent, /Ready for review/);
});

test('A host note and running footer have their own place in the popup', async (context) => {
  const show = await fixture(context);
  await show({ state: { kind: 'running', step: 'Saving to GitHub…', progress: { completed: 2, total: 4 } }, note: 'Demo note.', runningNote: 'Keep going.' });
  assert.equal(toastMessages(), 'Demo note.');
  assert.equal(document.querySelector('.publish-status-note') ?? undefined, undefined);
  assert.equal(document.querySelector('.modal-footer > span').textContent, 'Keep going.');
  await show({ kind: 'running', step: 'Saving to GitHub…' });
  assert.equal(document.querySelector('.modal-footer > span').textContent, 'Keep Stacki open until publishing finishes.');
});

const RUNNING = { kind: 'running', run: 3, step: 'Deploying…' };

test('A running publish stops at once, only where the host can stop it', async (context) => {
  const show = await fixture(context);
  const stops = [];
  const stop = () => stops.push('stop');
  const button = () => [...document.querySelectorAll('.modal-footer button')].find((element) => /Stop/.test(element.textContent));
  await show({ state: RUNNING });
  assert.equal(button(), undefined, 'a host without stop, as Studio, offers none');
  await show({ state: { kind: 'running', step: 'Preparing publish…' }, stop });
  assert.equal(button().getAttribute('aria-disabled'), 'true', 'there is no run to stop yet');
  await show({ state: RUNNING, stop });
  await act(async () => button().click());
  assert.deepEqual(stops, ['stop'], 'no confirmation');
  await show({ state: { ...RUNNING, stop: 'requested', step: 'Stopping publish…' }, stop });
  assert.equal(button().textContent, 'Stopping…');
  assert.equal(button().getAttribute('aria-disabled'), 'true');
  await act(async () => button().click());
  assert.deepEqual(stops, ['stop'], 'a disabled Stop does nothing');
  await show({ state: { ...RUNNING, stop: 'unavailable' }, stop });
  assert.equal(button().textContent, 'Stop');
  assert.equal(button().getAttribute('aria-disabled'), 'true', 'only cleanup is left');
  assert.match(document.body.textContent, /Stopping publish…/);
});

test('A stopped publish says what went out and never claims nothing did when it is not known', async (context) => {
  const show = await fixture(context);
  const text = () => document.body.textContent;
  await show({ kind: 'stopped', github: false, hosting: false });
  assert.match(text(), /Publishing stopped/);
  assert.match(text(), /Nothing was sent to GitHub or your host\./);
  await show({ kind: 'stopped', github: false, hosting: false, ownCode: 'started' });
  assert.match(text(), /Stacki sent nothing to GitHub or your host\. Your own build, scripts and Git hooks may have sent things/);
  assert.doesNotMatch(text(), /Nothing was sent/);
  await show({ kind: 'stopped', github: false, hosting: false, ownCode: 'started', interrupted: 'scripts' });
  assert.match(text(), /A build or script left something running\./);
  assert.match(text(), /Stacki sent nothing/);
  await show({ kind: 'stopped', github: false, hosting: true, skipped: 'afterScripts' });
  assert.match(text(), /After-publish scripts did not run\./);
  await show({ kind: 'stopped', github: false, hosting: false, commit: 'local' });
  assert.match(text(), /A commit was made on this computer but not pushed/);
  await show({ kind: 'stopped', github: false, hosting: false, interrupted: 'github' });
  assert.match(text(), /GitHub may or may not have received it/);
  assert.doesNotMatch(text(), /Nothing was sent/);
  await show({ kind: 'stopped', github: true, hosting: false, interrupted: 'hosting' });
  assert.match(text(), /Changes pushed to GitHub/);
  assert.match(text(), /Your host may still finish what it already received/);
  assert.match(text(), /What already went out stays/);
  assert.doesNotMatch(text(), /Nothing was sent/);
  assert.equal(document.querySelector('.modal-footer button').textContent, 'Close');
});

test('An outcome reached while the project was closed is shown, and closing it dismisses it', async (context) => {
  const render = await fixture(context, 'DesktopPublishButton');
  const dismissed = [];
  window.avb = {
    projectMetadata: async () => ({ ok: true, value: {} }),
    publishAvailability: async () => ({ github: 'pending', hosting: 'unconfigured' }),
    publishState: async () => ({ kind: 'stopped', run: 3, github: true, hosting: false }),
    publishDismiss: async (input) => {
      dismissed.push(input);
      return { kind: 'idle' };
    },
    gitInfo: async () => ({ isRepo: false }),
    onFsChanged: () => () => {},
    onAssetsChanged: () => () => {},
    onCmsChanged: () => () => {},
    onCssChanged: () => () => {},
  };
  await render({ projectPath: '/project', flushSave: async () => {}, refresh: async () => {}, saveState: undefined, repository: undefined });
  assert.match(document.body.textContent, /Publishing stopped/);
  await act(async () => document.querySelector('.publish-status .modal-footer button').click());
  await waitFor({ what: 'the dismissal', read: () => dismissed.length, until: (count) => count === 1 });
  assert.deepEqual(dismissed, [{ run: 3 }]);
});

test('A closed project’s publish is named in the title bar and can be stopped there', async (context) => {
  const render = await fixture(context, 'BackgroundPublish');
  const stopped = [];
  window.avb = {
    publishBackground: async () => ({ kind: 'publish', run: 3, projectName: 'website', state: RUNNING }),
    publishStop: async (input) => {
      stopped.push(input);
      return { ...RUNNING, stop: 'requested', step: 'Stopping publish…' };
    },
  };
  await render({});
  const chip = () => document.querySelector('.publish-background');
  assert.equal(chip().textContent, 'Publishing \u2068website\u2069…');
  assert.equal(chip().getAttribute('data-tooltip'), 'Publishing \u2068website\u2069…');
  await act(async () => chip().click());
  await waitFor({ what: 'the popup', read: () => document.querySelector('.publish-status') !== null, until: Boolean });
  assert.match(document.querySelector('.publish-status').textContent, /Project: \u2068website\u2069/, 'the popup says whose publish it is');
  const buttons = () => [...document.querySelectorAll('.publish-status .modal-footer button')].map((button) => button.textContent);
  assert.deepEqual(buttons(), ['Close', 'Stop']);
  await act(async () => document.querySelector('.publish-status .modal-footer button:last-child').click());
  assert.deepEqual(stopped, [{ run: 3 }]);
  assert.deepEqual(buttons(), ['Close', 'Stopping…']);
});

test('Focus stays in the popup when Stop disables itself and when the run ends', async (context) => {
  const show = await fixture(context);
  const stop = () => {};
  await show({ state: RUNNING, stop });
  const button = document.querySelector('.modal-footer button');
  button.focus();
  await show({ state: { ...RUNNING, stop: 'requested' }, stop });
  assert.equal(document.activeElement, button);
  await show({ state: { kind: 'stopped', run: 3, github: false, hosting: false }, stop });
  assert.equal(document.querySelector('.publish-status').contains(document.activeElement), true);
});

test('The chip asks until the run ends, and closing its outcome dismisses it', async (context) => {
  const render = await fixture(context, 'BackgroundPublish');
  const dismissed = [];
  let asked = 0;
  window.avb = {
    publishBackground: async () => {
      asked += 1;
      const state = asked === 1 ? RUNNING : { kind: 'done', run: 3, github: true, hosting: false };
      return { kind: 'publish', run: 3, projectName: 'website', state };
    },
    publishDismiss: async (input) => {
      dismissed.push(input);
      return { kind: 'idle' };
    },
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  context.onTestFinished(() => vi.useRealTimers());
  await render({});
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  await act(async () => vi.advanceTimersByTimeAsync(20000));
  assert.equal(asked, 2, 'a finished run is not asked about again');
  vi.useRealTimers();
  await act(async () => document.querySelector('.publish-background').click());
  await waitFor({ what: 'the popup', read: () => document.querySelector('.publish-status') !== null, until: Boolean });
  await act(async () => document.querySelector('.publish-status .modal-footer button').click());
  await waitFor({ what: 'the chip to go', read: () => document.querySelector('.publish-background') === null, until: Boolean });
  assert.deepEqual(dismissed, [{ run: 3 }]);
});

test('A role without a Publish button sees the open project’s publish in the chip', async (context) => {
  const render = await fixture(context, 'BackgroundPublish');
  const asked = [];
  window.avb = {
    publishBackground: async (openProject) => {
      asked.push(openProject);
      return { kind: 'none' };
    },
  };
  await render({ openProject: '/website', publishButton: true });
  await render({ openProject: '/website', publishButton: false });
  assert.deepEqual(asked, ['/website', undefined]);
});
