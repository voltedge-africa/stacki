// Goal: in a browser's tab, where nothing can photograph the window, an AI screenshot, a short recording and an app's
// canvas snapshot show what is on screen: the editor's own panels and the previewed site inside them, which is another
// origin. The drawing is held to the browser's own photograph of the same moment.
// Method: the built server and this computer's Chromium. The site has what a drawing gets wrong first: a design
// system's variables in shorthands, `rem` on a resized root, a web font, pictures in markup and in styles, a fixed
// header, a running animation, form state, and attributes no XML document may hold. The page asks for its pictures
// through `window.avb`, as the composer and the app host do; DevTools photographs the same page; the two are compared
// pixel by pixel in the page itself. A drawing is not a photograph (text is smoothed a little differently), so what is
// asserted is how many pixels differ by more than an eye would pass over.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { CANVAS, hasBrowser, inBrowser, makeSite, SELECTED_ROWS, serveEditor } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { waitForSteady } from '../../helpers/waitFor.mts';

const browserTest = test.runIf(hasBrowser);

const PAGE = `---
---
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style is:global>
      :root { --gap: 24px; --accent: #e4572e; font-size: 62.5%; }
      * { box-sizing: border-box; }
      body { margin: 0; font: 400 1.8rem/1.5 system-ui, sans-serif; background: #fdf6e3; color: #1b2a41; }
      .hero { padding: var(--gap); padding-left: 60px; background: linear-gradient(120deg, #cfe8ff, #ffd9ec); }
      .headline { font-size: 5rem; margin: 0 0 1rem; color: var(--accent); }
      .row { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--gap); padding: var(--gap); }
      .card { padding: 2rem; border-radius: 12px; background: #fff; box-shadow: 0 6px 24px rgb(0 0 0 / .18); }
      .card::before { content: "+ "; color: #f3a712; }
      .dots { height: 90px; background: url("/dots.svg") 0 0 / 30px 30px; }
      .held { width: 80px; height: 40px; background: #2e86ab; animation: held 1s forwards; }
      .done { animation: done 1ms; }
      @keyframes held { to { transform: translateX(200px); } }
      @keyframes done { from { opacity: 0; } to { opacity: 0.2; } }
      header { position: fixed; top: 0; right: 0; background: #1b2a41; color: #fff; padding: 8px 16px; }
    </style>
  </head>
  <body>
    <header>Fixed</header>
    <section class="hero"><h1 class="headline">Walking skeleton</h1><p class="lede done" @click="open" x-on:click.prevent="y">The first paragraph.</p></section>
    <div class="row"><div class="card">One</div><div class="card"><img src="/block.svg" width="60" height="40" alt="" /></div><div class="card"><input value="typed" /></div></div>
    <div class="dots"></div>
    <div class="held"></div>
  </body>
</html>
`;

/** In the page: the share of pixels of two pictures (data URLs) that differ by more than a tenth in any colour. */
const DIFFERENCE = `async (one, other, region) => {
  const pixels = async (address) => {
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = region.width;
    canvas.height = region.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, image.naturalWidth === region.width ? 0 : region.x, image.naturalHeight === region.height ? 0 : region.y, region.width, region.height, 0, 0, region.width, region.height);
    return context.getImageData(0, 0, region.width, region.height).data;
  };
  const [left, right] = [await pixels(one), await pixels(other)];
  let different = 0;
  for (let at = 0; at < left.length; at += 4) {
    if (Math.max(Math.abs(left[at] - right[at]), Math.abs(left[at + 1] - right[at + 1]), Math.abs(left[at + 2] - right[at + 2])) > 26) {
      different += 1;
    }
  }
  return different / (left.length / 4);
}`;

browserTest('a screenshot, a snapshot and a recording of the editor and the site in it look like the window', async (context) => {
  const root = longTemporaryFolder('stacki-captures-');
  const site = makeSite(root, { page: PAGE });
  fs.mkdirSync(path.join(site, 'public'));
  fs.writeFileSync(
    path.join(site, 'public', 'dots.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><circle cx="15" cy="15" r="9" fill="#6a4c93"/></svg>',
  );
  fs.writeFileSync(
    path.join(site, 'public', 'block.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#1982c4"/></svg>',
  );
  const server = await serveEditor(context, { root, project: site });
  await inBrowser(server.url.href, async ({ page, until }) => {
    await until(
      'the heading is selected on the canvas',
      `(${CANVAS}?.contentWindow.postMessage({ suiteAsk: { kind: 'click', selector: '.headline' } }, '*'), ${SELECTED_ROWS}.includes('.headline'))`,
    );
    // Both held still: the site's animation has reached its end, and no tooltip or spinner is on its way.
    await waitForSteady({
      what: 'the window stands still',
      read: async () => (await page.picture({ width: 1500 })).toString('base64'),
      until: () => true,
      pollCountMax: 600,
    });
    const project = JSON.stringify(site);
    const whole = '{ x: 0, y: 0, width: innerWidth, height: innerHeight }';
    const photograph = `data:image/png;base64,${(await page.picture({ width: 1500 })).toString('base64')}`;
    await page.evaluate(`(window.suitePhotograph = ${JSON.stringify(photograph)}, true)`);

    const shot = (rect: string): string => `(async () => {
      const answer = await window.avb.aiScreenshot({ projectPath: ${project}, rect: ${rect} });
      if (!answer.ok) { throw new Error(JSON.stringify(answer)); }
      return { address: 'data:' + answer.value.mimeType + ';base64,' + answer.value.data, width: answer.value.width, height: answer.value.height };
    })()`;
    const windowDifference = Number(
      await page.evaluate(`(async () => { const { address } = await ${shot(whole)}; return (${DIFFERENCE})(address, window.suitePhotograph, ${whole}); })()`),
    );
    assert.ok(windowDifference < 0.02, `the window: ${(windowDifference * 100).toFixed(2)}% of the pixels differ`);

    const canvasRegion = `(() => { const box = document.querySelector('.frame-clip').getBoundingClientRect(); return { x: Math.ceil(box.left), y: Math.ceil(box.top), width: Math.floor(box.width) - 1, height: 500 }; })()`;
    const canvasDifference = Number(
      await page.evaluate(
        `(async () => { const region = ${canvasRegion}; const { address } = await ${shot('region')}; return (${DIFFERENCE})(address, window.suitePhotograph, region); })()`,
      ),
    );
    assert.ok(canvasDifference < 0.02, `the canvas: ${(canvasDifference * 100).toFixed(2)}% of the pixels differ`);

    // The app host's channel: a PNG no wider than asked.
    const snapshot: unknown = await page.evaluate(`(async () => {
      const answer = await window.avb.appCanvasSnapshot({ rect: ${canvasRegion}, widthMax: 320 });
      if (!answer.ok) { throw new Error(JSON.stringify(answer)); }
      const image = new Image();
      image.src = answer.value.url;
      await image.decode();
      return { png: answer.value.url.startsWith('data:image/png;base64,'), width: image.naturalWidth, said: answer.value.width, bytes: answer.value.url.length };
    })()`);
    assert.deepEqual({ ...Object(snapshot), bytes: undefined }, { png: true, width: 320, said: 320, bytes: undefined });

    // A recording: frames arrive while it runs, thumbnails when it stops, a full frame when it is asked for.
    await page.evaluate(`(async () => {
      window.suiteAct = async (action) => { const answer = await window.avb.aiRecord({ projectPath: ${project}, action }); if (!answer.ok) { throw new Error(JSON.stringify(answer)); } return answer.value; };
      window.suiteRecording = (await window.suiteAct({ kind: 'start', rect: ${canvasRegion} })).id;
      return true;
    })()`);
    await until('three frames are recorded', `window.suiteAct({ kind: 'status', id: window.suiteRecording }).then((status) => status.frames >= 3)`);
    const recorded: unknown = await page.evaluate(`(async () => {
      const act = window.suiteAct;
      const id = window.suiteRecording;
      const stopped = await act({ kind: 'stop', id });
      const full = await act({ kind: 'frame', id, index: 0 });
      await act({ kind: 'discard', id });
      return { frames: stopped.frames.length, reason: stopped.stopReason, thumb: stopped.frames[0].thumb.length > 0, type: full.image.mimeType };
    })()`);
    assert.ok(typeof recorded === 'object' && recorded !== null);
    assert.ok(Number(Reflect.get(recorded, 'frames')) >= 3, JSON.stringify(recorded));
    assert.deepEqual({ ...recorded, frames: 0 }, { frames: 0, reason: 'person', thumb: true, type: 'image/jpeg' });
  });
});
