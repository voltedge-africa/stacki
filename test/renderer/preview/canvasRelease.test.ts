// Goal: a canvas frame's page is let go only through an ask that ended with a picture, stays loaded whenever the ask
// ends any other way, and comes back behind its picture; no answer to an ask that was given up changes anything; and
// the words between the editor and the frame are read strictly.
// Method: the pure state function and the parsers themselves, bundled through the renderer's bundler
// (test/helpers/rendererModule.ts). Every sequence of events up to a stated length is also run, to hold the
// properties that must be true whatever the order.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as CanvasReleaseModule from '../../../src/features/preview/canvasRelease.ts';
import type * as CanvasReleaseWords from '../../../shared/properties/canvasRelease.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isCanvasRelease(value: unknown): value is typeof CanvasReleaseModule {
  return typeof value === 'object' && value !== null && 'nextCanvasRelease' in value && 'stillOf' in value && 'stillScale' in value;
}
function isWords(value: unknown): value is typeof CanvasReleaseWords {
  return typeof value === 'object' && value !== null && 'parseCanvasReleaseAnswer' in value && 'parseHeldPress' in value;
}
const loaded = loadRenderer('src/features/preview/canvasRelease.ts');
assert.ok(isCanvasRelease(loaded), 'canvasRelease exports what this test calls');
const { nextCanvasRelease, stillOf, stillScale, CANVAS_LIVE, CANVAS_RELEASE_LIMITS } = loaded;
const words = loadRenderer('shared/properties/canvasRelease.ts');
assert.ok(isWords(words), 'the words export what this test calls');
const { parseCanvasReleaseAsk, parseCanvasReleaseAnswer, parseHeldPress, isScrollRestored, CANVAS_RELEASE_MESSAGE } = words;

type State = CanvasReleaseModule.CanvasRelease;
type Event = CanvasReleaseModule.CanvasReleaseEvent;

const still = { picture: 'data:image/png;base64,AAAA', key: '["http://127.0.0.1:1/",0]' };
const run = (events: readonly Event[], from: State = CANVAS_LIVE): State => events.reduce(nextCanvasRelease, from);

test('a resting editor asks, and only a picture unloads the page', () => {
  assert.deepEqual(run([{ kind: 'rest', ask: 1 }]), { kind: 'asking', ask: 1 });
  assert.deepEqual(
    run([
      { kind: 'rest', ask: 1 },
      { kind: 'pictured', ask: 1, still },
    ]),
    { kind: 'released', still },
  );
  assert.deepEqual(
    run([
      { kind: 'rest', ask: 1 },
      { kind: 'pictured', ask: 1, still: undefined },
    ]),
    CANVAS_LIVE,
    'the frame said no, or could not draw',
  );
  assert.deepEqual(run([{ kind: 'pictured', ask: 1, still }]), CANVAS_LIVE, 'a picture nobody asked for unloads nothing');
});

test('an ask that was given up is never answered', () => {
  const woken = run([{ kind: 'rest', ask: 1 }, { kind: 'wake' }, { kind: 'pictured', ask: 1, still }]);
  assert.deepEqual(woken, CANVAS_LIVE, 'the person came back while the picture was drawn: the page stays');
  const pointedElsewhere = run([{ kind: 'rest', ask: 1 }, { kind: 'retarget' }, { kind: 'pictured', ask: 1, still }]);
  assert.deepEqual(pointedElsewhere, CANVAS_LIVE, 'a picture of another page than the one on show is not used');
  const askedAgain = run([{ kind: 'rest', ask: 1 }, { kind: 'wake' }, { kind: 'rest', ask: 2 }, { kind: 'pictured', ask: 1, still }]);
  assert.deepEqual(askedAgain, { kind: 'asking', ask: 2 }, 'the first ask’s late answer does not stand for the second');
});

test('coming back loads the page behind its picture, and the picture goes when the page is in place', () => {
  const released: State = { kind: 'released', still };
  assert.deepEqual(run([{ kind: 'wake' }], released), { kind: 'returning', still });
  assert.deepEqual(run([{ kind: 'wake' }, { kind: 'shown' }], released), CANVAS_LIVE);
  assert.deepEqual(run([{ kind: 'shown' }], released), released, 'nothing is shown while nothing loads');
  assert.deepEqual(run([{ kind: 'retarget' }], released), { kind: 'returning', still }, 'another page to show loads behind the picture');
  assert.deepEqual(run([{ kind: 'wake' }, { kind: 'rest', ask: 0 }], released), { kind: 'returning', still }, 'a page asked for is loaded to the end');
  assert.deepEqual(run([{ kind: 'wake' }, { kind: 'retarget' }, { kind: 'wake' }], released), { kind: 'returning', still });
});

test('whatever happens, the picture is shown exactly while the page is not', () => {
  const events: readonly Event[] = [
    { kind: 'rest', ask: 1 },
    { kind: 'rest', ask: 2 },
    { kind: 'wake' },
    { kind: 'pictured', ask: 1, still },
    { kind: 'pictured', ask: 2, still },
    { kind: 'pictured', ask: 1, still: undefined },
    { kind: 'shown' },
    { kind: 'retarget' },
  ];
  const SEQUENCE_LENGTH = 5;
  let sequences = 0;
  // Every sequence of five events, 8^5 of them, a length at a time: the states after n events, then after n + 1.
  let reached: readonly State[] = [CANVAS_LIVE];
  for (let length = 0; length <= SEQUENCE_LENGTH; length += 1) {
    const following: State[] = [];
    for (const state of reached) {
      sequences += 1;
      const picture = stillOf(state);
      assert.equal(picture !== undefined, state.kind === 'released' || state.kind === 'returning');
      if (state.kind === 'live' || state.kind === 'asking') {
        assert.equal(picture, undefined, 'a loaded page is never behind a picture unless it is on its way back');
      }
      if (length === SEQUENCE_LENGTH) {
        continue;
      }
      for (const event of events) {
        const next = nextCanvasRelease(state, event);
        if (state.kind === 'live' && next.kind !== 'live') {
          assert.equal(event.kind, 'rest', 'only a resting editor starts a release');
        }
        if (next.kind === 'released' && state.kind === 'asking') {
          assert.ok(event.kind === 'pictured' && event.still !== undefined && event.ask === state.ask, 'only the asked picture unloads');
        }
        if (event.kind === 'wake') {
          assert.notEqual(next.kind, 'released', 'an awake editor never shows only a picture');
          assert.notEqual(next.kind, 'asking', 'an awake editor asks nothing');
        }
        following.push(next);
      }
    }
    reached = following;
  }
  assert.ok(sequences > 8 ** SEQUENCE_LENGTH);
});

test('the picture has the pixels the screen shows, within its own bound', () => {
  assert.equal(stillScale({ widthPx: 1440, heightPx: 900, shownScale: 1, devicePixelRatio: 1 }), 1);
  assert.equal(stillScale({ widthPx: 1440, heightPx: 900, shownScale: 0.5, devicePixelRatio: 2 }), 1, 'zoomed out on a dense screen');
  assert.equal(
    stillScale({ widthPx: 400, heightPx: 300, shownScale: 1, devicePixelRatio: 8 }),
    CANVAS_RELEASE_LIMITS.stillScaleMax,
    'a small frame stops at the scale bound',
  );
  const dense = stillScale({ widthPx: 1440, heightPx: 900, shownScale: 1, devicePixelRatio: 8 });
  assert.ok(dense > 3 && dense < CANVAS_RELEASE_LIMITS.stillScaleMax, 'a desktop frame on a very dense screen stops at the pixel bound first');
  // The all-breakpoints canvas draws a frame as tall as its page: the picture is softer, the page is not cut.
  const tall = { widthPx: 1440, heightPx: 400_000, shownScale: 1, devicePixelRatio: 1 };
  const scale = stillScale(tall);
  assert.ok(scale > 0, 'a page of any height has a picture');
  assert.ok(tall.widthPx * tall.heightPx * scale * scale <= CANVAS_RELEASE_LIMITS.stillPixelsMax * 1.0001);
  assert.ok(stillScale({ widthPx: 1440, heightPx: 900, shownScale: 0, devicePixelRatio: 1 }) > 0, 'a frame not laid out yet still gets a scale above 0');
});

test('the words between the editor and the frame are read strictly', () => {
  assert.equal(parseCanvasReleaseAsk({ type: CANVAS_RELEASE_MESSAGE.ask, id: 7 }), 7);
  assert.equal(parseCanvasReleaseAsk({ type: CANVAS_RELEASE_MESSAGE.ask, id: '7' }), undefined);
  assert.equal(parseCanvasReleaseAsk({ type: 'avb:alive', id: 7 }), undefined);
  assert.equal(parseCanvasReleaseAsk(undefined), undefined);

  assert.deepEqual(parseCanvasReleaseAnswer({ type: CANVAS_RELEASE_MESSAGE.answer, id: 7 }, 7), { id: 7, held: undefined });
  assert.deepEqual(parseCanvasReleaseAnswer({ type: CANVAS_RELEASE_MESSAGE.answer, id: 7, held: 'editing' }, 7), { id: 7, held: 'editing' });
  assert.equal(parseCanvasReleaseAnswer({ type: CANVAS_RELEASE_MESSAGE.answer, id: 6 }, 7), undefined, "another ask's answer");
  // A reason from a newer frame that this editor does not know is still a no.
  assert.equal(parseCanvasReleaseAnswer({ type: CANVAS_RELEASE_MESSAGE.answer, id: 7, held: 'recording' }, 7)?.held, 'pending');
  assert.equal(parseCanvasReleaseAnswer({ type: CANVAS_RELEASE_MESSAGE.answer, id: 7, held: false }, 7)?.held, 'pending');

  assert.deepEqual(parseHeldPress({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: 12.5, y: 0 }), { x: 12.5, y: 0 });
  assert.equal(parseHeldPress({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: -1, y: 0 }), undefined);
  assert.equal(parseHeldPress({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: Number.NaN, y: 0 }), undefined);
  assert.equal(parseHeldPress({ type: CANVAS_RELEASE_MESSAGE.heldPress, x: 1 }), undefined);

  assert.equal(isScrollRestored({ type: CANVAS_RELEASE_MESSAGE.restored }), true);
  assert.equal(isScrollRestored({ type: CANVAS_RELEASE_MESSAGE.answer }), false);
  assert.equal(isScrollRestored('avb:scroll-restored'), false);
});
