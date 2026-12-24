// Goal: the start screen stays light. What it evaluates is under the budget written in scripts/reports/clientWeight.mts, and
// its code words itself only from the message namespaces it loads.
// Method: the report itself, run as a person runs it: it builds the renderer in memory and exits with 1 on either fault.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'vite-plus/test';
import { repoPath } from '../../helpers/sources.ts';

test('the start screen is within its budget and has its words', () => {
  // VITEST would make the build read the suites' own configuration (vite.config.mts).
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'VITEST'));
  const report = spawnSync(process.execPath, [repoPath('scripts/reports/clientWeight.mts'), '--top', '5'], { encoding: 'utf8', env: environment });
  assert.equal(report.status, 0, `${report.stdout}\n${report.stderr}`);
  assert.match(report.stdout, /\(a\) start screen: [\d,]+ KB/);
  assert.match(report.stdout, /\(b\) project open: [\d,]+ KB/);
});
