// Goal: every started publish ends in a terminal state, even when a step throws instead of returning a Result, so
// the dialog can be dismissed and a new publish is accepted. Method: the real publisher on temporary Git projects
// with a local bare remote, and throws injected through the seams it already takes (the temporary folder, the deploy
// link store). Each case checks the message, what had completed, the logged stack and the next start.
import assert from 'node:assert/strict';
import { test, vi } from 'vite-plus/test';
import { DesktopPublisher } from '#dist/electron/project/publisher.js';
import { PUBLISH_TEMPORARY_SEAMS, type PublishTemporarySeams } from '#dist/electron/project/publishTemporary.js';
import { assert as invariant } from '#dist/shared/core/assert.js';
import { DEFAULT_PUBLISH_CONFIG } from '#dist/shared/properties/publishConfig.js';
import { fakeLinkStore, finished, publishSite, write } from '../../helpers/publishSite.ts';

const LINK = 'https://api.host.example/deploy_hooks/token';

/** Seams whose temporary folder throws once, from the first step of the next run, outside every Result. */
function throwingOnce(logged: string[], failure: () => void): PublishTemporarySeams {
  let thrown = false;
  return {
    ...PUBLISH_TEMPORARY_SEAMS,
    log: (message) => logged.push(message),
    temporaryRoot: () => {
      if (!thrown) {
        thrown = true;
        failure();
      }
      return PUBLISH_TEMPORARY_SEAMS.temporaryRoot();
    },
  };
}

const linkConfig = { ...DEFAULT_PUBLISH_CONFIG, customHosting: { deploy: 'link' } };

for (const [name, detail, failure] of [
  [
    'a permission error',
    'EACCES: permission denied',
    (): never => {
      throw new Error('EACCES: permission denied');
    },
  ],
  ['a broken invariant', 'Assertion failed: the folder is known', (): void => invariant(false, 'the folder is known')],
] as const) {
  test(`${name} fails the run, is logged with its stack and lets the next publish start`, async (context) => {
    const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
    const logged: string[] = [];
    const publisher = new DesktopPublisher(throwingOnce(logged, failure));
    assert.equal(publisher.start(site.root, 'github', 'Update').kind, 'running');
    assert.deepEqual(await finished(publisher, site.root), {
      kind: 'failed',
      // The fault's own text is for the log alone.
      message: 'Publishing stopped unexpectedly.',
      messageRef: { key: 'publish.error.unexpected' },
      github: false,
      hosting: false,
    });
    assert.equal(logged.length, 1);
    assert.ok(logged[0]?.includes(detail));
    assert.match(logged[0] ?? '', /\n\s+at /);
    write(site.root, 'page.txt', 'A draft');
    assert.equal(publisher.start(site.root, 'github', 'Update').kind, 'running');
    assert.equal((await finished(publisher, site.root)).kind, 'done');
  });
}

test('a throw after the push still says GitHub was reached', async (context) => {
  const site = await publishSite(context, { publish: linkConfig });
  const store = fakeLinkStore(site.userData);
  assert.equal((await store.save(site.root, LINK)).ok, true);
  const linkToSend = store.linkToSend.bind(store);
  let asked = 0;
  // Asked once before anything leaves, then again after the push: the second answer throws.
  vi.spyOn(store, 'linkToSend').mockImplementation(async (...parameters) => {
    asked += 1;
    if (asked > 1) {
      throw new Error('EPERM');
    }
    return linkToSend(...parameters);
  });
  const publisher = new DesktopPublisher({ ...PUBLISH_TEMPORARY_SEAMS, log: () => undefined }, { deployLinks: store });
  write(site.root, 'page.txt', 'A draft');
  publisher.start(site.root, 'all', 'Update');
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.github, true);
  assert.equal(state.hosting, false);
  assert.equal(state.handoff, 'github');
});

test('a destination publish that throws after its push fails under its own name and says so', async (context) => {
  const destination = {
    id: 'staging',
    label: 'Staging',
    target: { kind: 'link', branch: 'staging' },
    buildScript: 'build:staging',
    beforePublish: [],
    afterPublish: [],
  };
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG, destinations: { version: 1, destinations: [destination] } });
  const store = fakeLinkStore(site.userData);
  assert.equal((await store.save(site.root, LINK, 'staging')).ok, true);
  const linkToSend = store.linkToSend.bind(store);
  let asked = 0;
  // The first run is asked before its push and again after it, where the second answer throws.
  vi.spyOn(store, 'linkToSend').mockImplementation(async (...parameters) => {
    asked += 1;
    if (asked > 1) {
      throw new Error('EACCES');
    }
    return linkToSend(...parameters);
  });
  const publisher = new DesktopPublisher({ ...PUBLISH_TEMPORARY_SEAMS, log: () => undefined }, { deployLinks: store });
  publisher.start(site.root, 'destination:staging');
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.messageRef?.key, 'publish.error.unexpected');
  assert.equal(state.github, true);
  assert.equal(state.hosting, false);
  assert.deepEqual(state.destination, { id: 'staging', label: 'Staging' });
  assert.equal(publisher.start(site.root, 'destination:staging').kind, 'running');
  await finished(publisher, site.root);
});

test('a throw during cleanup leaves the decided outcome alone', async (context) => {
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  const logged: string[] = [];
  const publisher = new DesktopPublisher({
    ...PUBLISH_TEMPORARY_SEAMS,
    remove: async () => {
      throw new Error('held');
    },
    log: (message) => {
      logged.push(message);
      if (message.includes('could not remove')) {
        throw new Error('log failed');
      }
    },
  });
  write(site.root, 'page.txt', 'A draft');
  publisher.start(site.root, 'github', 'Update');
  assert.equal((await finished(publisher, site.root)).kind, 'done');
  await vi.waitFor(() => assert.ok(logged.some((message) => message.includes('unexpected error'))));
  assert.equal(publisher.state(site.root).kind, 'done');
});

test('a fault that quotes a deploy link or a token shows neither, on screen or in the log', async (context) => {
  const secret = 'ghp_0123456789abcdefSECRET';
  const site = await publishSite(context, { publish: DEFAULT_PUBLISH_CONFIG });
  const logged: string[] = [];
  const publisher = new DesktopPublisher(
    throwingOnce(logged, () => {
      throw new Error(`Command failed: deploy https://api.host.example/hooks/${secret} --token ${secret}\n${secret}`);
    }),
  );
  publisher.start(site.root, 'github', 'Update');
  const state = await finished(publisher, site.root);
  assert.ok(state.kind === 'failed');
  assert.equal(state.message, 'Publishing stopped unexpectedly.');
  assert.ok(!JSON.stringify(state).includes(secret));
  assert.ok(!logged.join('\n').includes(secret));
  assert.ok(!logged.join('\n').includes('api.host.example'));
});
