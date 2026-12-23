// Bounds each Vitest worker's memory, for as long as a run lasts. Vitest loads this once, in the
// process that starts the workers.
//
// Why: one failing `assert.equal` on two React-rendered jsdom nodes built a diff of the whole fiber
// tree and passed 4 GB in five seconds, outside the V8 heap where `--max-old-space-size` cannot stop
// it, and the worker's own timers never ran while it did (docs/memory-safety.md). So the parent watches:
// once a second it reads every worker's resident memory and kills one past the bound, which Vitest
// reports as that suite's failure. A program suite is watched by the pool that runs it (testPool.ts).

import { execFile } from 'node:child_process';
import { POOL_LIMITS } from '#dist/scripts/gate/testPool.js';

const PS_OUTPUT_BYTES_MAX = 16 * 1024 * 1024;

/** The processes `parent` started that hold more than `rssBytesMax`, from `ps -o pid=,ppid=,rss=` output (rss in kilobytes). */
export function workersPastBound(psOutput: string, parent: number, rssBytesMax: number): readonly { readonly processId: number; readonly rssBytes: number }[] {
  return psOutput.split('\n').flatMap((line) => {
    const [processId, parentId, rssKilobytes] = line.trim().split(/\s+/).map(Number);
    if (processId === undefined || parentId !== parent || rssKilobytes === undefined) {
      return [];
    }
    const rssBytes = rssKilobytes * 1024;
    return rssBytes > rssBytesMax ? [{ processId, rssBytes }] : [];
  });
}

export default function watchWorkerMemory(): (() => void) | undefined {
  // Windows has no `ps`; a suite's time limit still holds there.
  if (process.platform === 'win32') {
    return undefined;
  }
  let sampling = false;
  const sampler = setInterval(() => {
    // A loaded machine slows `ps`, and piling samples on it would add to the load.
    if (sampling) {
      return;
    }
    sampling = true;
    execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { maxBuffer: PS_OUTPUT_BYTES_MAX }, (error, stdout) => {
      sampling = false;
      // A failed sample is skipped, not fatal: the next one comes in a second.
      if (error !== null) {
        return;
      }
      for (const worker of workersPastBound(stdout, process.pid, POOL_LIMITS.commandRssBytesMax)) {
        const gigabytes = (worker.rssBytes / 1024 ** 3).toFixed(1);
        console.error(
          `Killed test worker ${worker.processId}: it held ${gigabytes} GB. A failing assert.equal on DOM nodes is the usual cause; see docs/memory-safety.md.`,
        );
        killWorker(worker.processId);
      }
    });
  }, POOL_LIMITS.memorySampleMs);
  sampler.unref();
  return () => clearInterval(sampler);
}

function killWorker(processId: number): void {
  try {
    process.kill(processId, 'SIGKILL');
  } catch {
    // ESRCH: it ended between the sample and now, which is what we want.
  }
}
