// Goal: moving a suite out of the every-run gate is explicit. Every suite is in exactly one tier; the
// every-run tier is what the full gate, Check's shards and the pre-push gate run; the nightly tier is
// switched off (empty, and nightly.yml has no schedule) since 2026-12-24; since 1.4.25 no suite
// blocks a release candidate (candidate.yml builds and smoke-tests only).
// Methodology: properties over the real suite list (the tiers partition it, the nightly tier is the
// suites testSuites.ts marks and there are none), the gate plan for a nightly run over a stand-in
// selection, and the real workflow files parsed with the YAML parser: which command each job runs,
// on which platforms, and what the final candidate job needs.
// Negative checks: a tier that dropped a suite, a nightly suite in a shard, a nightly run that also
// took a shard, or a schedule that came back over an empty tier fails one of the assertions here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import { parse } from 'yaml';
import { gatePlanFor } from '#dist/scripts/gate/gatePlan.js';
import { discoverTestFiles, SUITE_TIERS, suitesFor, suitesInTier, tierOf } from '#dist/scripts/gate/testDiscovery.js';
import { suitesInShard } from '#dist/scripts/gate/testShard.js';
import { TEST_SUITES } from '#dist/scripts/gate/testSuites.js';

const realSuites = suitesFor(discoverTestFiles(process.cwd()));
const PLATFORMS = ['ubuntu-latest', 'macos-latest', 'windows-latest'];

type Mapping = Readonly<Record<string, unknown>>;

function mapping(value: unknown, label: string): Mapping {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), `${label} is a mapping`);
  return Object.fromEntries(Object.entries(value));
}

function workflowJobs(name: string): Mapping {
  const source = readFileSync(`.github/workflows/${name}`, 'utf8');
  assert.ok(source.length < 100_000, `${name} is within the read bound`);
  return mapping(mapping(parse(source, { maxAliasCount: 0, uniqueKeys: true }), name)['jobs'], `${name} jobs`);
}

function runsOf(job: unknown): readonly string[] {
  const steps = mapping(job, 'job')['steps'];
  assert.ok(Array.isArray(steps), 'a job has steps');
  return steps.map((step: unknown) => String(mapping(step, 'step')['run'] ?? ''));
}

function platformsOf(job: unknown): unknown {
  return mapping(mapping(mapping(job, 'job')['strategy'], 'strategy')['matrix'], 'matrix')['os'];
}

test('the tiers partition the real suites: each suite is in exactly one', () => {
  assert.ok(realSuites.length > 100, 'the real list was discovered');
  const seen = new Map<string, number>();
  for (const tier of SUITE_TIERS) {
    for (const suite of suitesInTier(realSuites, tier)) {
      assert.equal(tierOf(suite), tier);
      seen.set(suite.file, (seen.get(suite.file) ?? 0) + 1);
    }
  }
  assert.equal(seen.size, realSuites.length, 'the union of the tiers is every suite');
  assert.ok(
    [...seen.values()].every((times) => times === 1),
    'no suite is in two tiers',
  );
});

test('the nightly tier is exactly the suites testSuites.ts marks, and it is empty', () => {
  const marked = Object.entries(TEST_SUITES)
    .filter(([, options]) => options.tier === 'nightly')
    .map(([file]) => file)
    .sort();
  const nightly = suitesInTier(realSuites, 'nightly').map((suite) => suite.file);
  assert.deepEqual([...nightly].sort(), marked);
  assert.deepEqual(nightly, [], 'the tier is switched off since 2026-12-24');
});

test("Check's shards carry the every-run tier only, and together all of it", () => {
  const everyRun = suitesInTier(realSuites, 'every-run');
  const sharded = [1, 2, 3, 4].flatMap((index) => suitesInShard(everyRun, { index, count: 4 }));
  assert.equal(sharded.length, everyRun.length);
  assert.ok(!sharded.some((suite) => tierOf(suite) === 'nightly'));
});

test('a nightly run builds fresh, skips the static checks, and takes no shard, checks part or names', () => {
  // The real tier is empty and the plan refuses an empty selection, so one real suite stands in.
  const nightly = realSuites.slice(0, 1);
  const plan = gatePlanFor({ queries: [], selected: nightly, tier: 'nightly' });
  assert.equal(plan.kind, 'full');
  assert.equal(plan.staticChecks, 'skip');
  assert.throws(() => gatePlanFor({ queries: [], selected: nightly, tier: 'nightly', shard: { index: 1, count: 4 } }), /nightly tier runs whole/);
  assert.throws(() => gatePlanFor({ queries: [], selected: nightly, tier: 'nightly', part: 'checks-all' }), /nightly tier runs whole/);
  assert.throws(() => gatePlanFor({ queries: ['soak'], selected: nightly, tier: 'nightly' }), /nightly tier runs whole/);
  assert.equal(gatePlanFor({ queries: [], selected: realSuites }).staticChecks, 'run', 'the every-run gate keeps its static checks');
});

test('nightly.yml runs the nightly tier by hand only, on all three platforms, and reports a red run', () => {
  const source = readFileSync('.github/workflows/nightly.yml', 'utf8');
  const on = mapping(mapping(parse(source, { maxAliasCount: 0, uniqueKeys: true }), 'nightly.yml')['on'], 'on');
  assert.deepEqual(Object.keys(on), ['workflow_dispatch'], 'no schedule while the tier is empty');
  const jobs = workflowJobs('nightly.yml');
  assert.deepEqual(platformsOf(jobs['suites']), PLATFORMS);
  const runs = runsOf(jobs['suites']);
  assert.ok(runs.some((run) => run.endsWith('bun run test --tier=nightly')));
  const report = mapping(jobs['report'], 'report');
  assert.deepEqual(report['needs'], ['suites']);
  assert.match(String(report['if']), /failure\(\)/, 'a failure is reported, not only shown in the run list');
  assert.ok(runsOf(report).some((run) => run.includes('gh issue create')));
});

test('since 1.4.25 no suite blocks a release candidate: the nightly tier is not in candidate.yml', () => {
  const jobs = workflowJobs('candidate.yml');
  assert.equal(jobs['nightly-suites'], undefined);
  for (const [name, job] of Object.entries(jobs)) {
    assert.ok(!runsOf(job).some((run) => /\bbun run test\b/.test(run)), `${name}: the candidate builds and smoke-tests, it runs no suite`);
  }
  const needs = mapping(jobs['candidate'], 'candidate')['needs'];
  assert.ok(Array.isArray(needs) && !needs.includes('nightly-suites'));
});

test("the full suite's shards run the every-run gate, never the nightly tier", () => {
  const runs = runsOf(workflowJobs('suite.yml')['shard']);
  assert.ok(runs.some((run) => run.endsWith('bun run test --shard=${{ matrix.shard }}/4')));
  assert.ok(!runs.some((run) => run.includes('--tier=')));
});
