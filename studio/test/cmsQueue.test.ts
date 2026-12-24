// Goal: reading content schemas cannot block other editors' saves or heartbeats.
// Method: hold a real content-config child behind a file gate, then acquire the
// project writer queue before releasing the child. The captured catalog stays immutable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, watch } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cmsFixture } from './cmsFixture';

test('CMS inspection releases the project queue before executing project code', { timeout: 60_000 }, async () => {
  const control = await mkdtemp(path.join(tmpdir(), 'studio-cms-gate-'));
  const entered = path.join(control, 'entered');
  const release = path.join(control, 'release');
  // The child waits on the gate file itself, and gives up after 15 seconds so a held queue ends as a failure.
  const source = [
    'import { writeFileSync, existsSync, watch } from "node:fs";',
    'await new Promise(resolve => {',
    `  const done = () => { watcher.close(); clearTimeout(giveUp); resolve(); };`,
    `  const watcher = watch(${JSON.stringify(control)}, () => { if (existsSync(${JSON.stringify(release)})) done(); });`,
    '  const giveUp = setTimeout(() => done(), 15000);',
    `  writeFileSync(${JSON.stringify(entered)}, "ready");`,
    '});',
    'export const collections = {};',
  ].join('\n');
  const fixture = await cmsFixture({ 'src/content.config.ts': source });
  const started = new Promise<void>((resolve) => {
    const watcher = watch(control, () => {
      if (existsSync(entered)) {
        watcher.close();
        resolve();
      }
    });
  });
  const reading = fixture.post('content:collections', 'studio');
  try {
    await started;
    // The read ends only once the child is released or gives up, so it winning means the queue was held.
    const result = await Promise.race([fixture.rooms.coordinator.run(async () => 'available'), reading.then(() => 'blocked')]);
    assert.equal(result, 'available', 'CMS reads must not retain the shared writer queue');
  } finally {
    await writeFile(release, 'continue');
    const response = await reading;
    await fixture.close();
    await rm(control, { recursive: true, force: true });
    assert.equal(response['error'], undefined);
  }
});
