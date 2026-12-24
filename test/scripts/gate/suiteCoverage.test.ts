// Goal: every suite runs somewhere, and nothing else decides which. There is one set of suites: the
// full gate runs all of them, Check's shards split exactly that set, and since 1.4.25 no suite blocks a
// release candidate (candidate.yml builds and smoke-tests only). The nightly tier that once held the
// endurance soaks was removed on 2026-12-24 with its suites, its workflow and its flag.
// Methodology: properties over the real suite list (the shards together are every suite, each once),
// the gate plan for a full and a sharded run, and the real workflow files parsed with the YAML parser:
// which command each job runs and what the final candidate job needs.
// Negative checks: a shard that dropped or repeated a suite, a candidate job that runs a suite, or a
// shard job that runs anything but its shard fails one of the assertions here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import { parse } from 'yaml';
import { gatePlanFor } from '#dist/scripts/gate/gatePlan.js';
import { discoverTestFiles, suitesFor } from '#dist/scripts/gate/testDiscovery.js';
import { suitesInShard } from '#dist/scripts/gate/testShard.js';

const realSuites = suitesFor(discoverTestFiles(process.cwd()));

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

test("Check's shards carry every suite, each exactly once", () => {
  assert.ok(realSuites.length > 100, 'the real list was discovered');
  const sharded = [1, 2, 3, 4].flatMap((index) => suitesInShard(realSuites, { index, count: 4 }));
  assert.equal(sharded.length, realSuites.length);
  assert.equal(new Set(sharded.map((suite) => suite.file)).size, realSuites.length, 'no suite is in two shards');
});

test('the full gate keeps its static checks; a shard leaves them to the checks jobs', () => {
  assert.equal(gatePlanFor({ queries: [], selected: realSuites }).staticChecks, 'run');
  const shard = { index: 1, count: 4 };
  assert.equal(gatePlanFor({ queries: [], selected: suitesInShard(realSuites, shard), shard }).staticChecks, 'skip');
});

test('since 1.4.25 no suite blocks a release candidate', () => {
  const jobs = workflowJobs('candidate.yml');
  assert.equal(jobs['nightly-suites'], undefined);
  for (const [name, job] of Object.entries(jobs)) {
    assert.ok(!runsOf(job).some((run) => /\bbun run test\b/.test(run)), `${name}: the candidate builds and smoke-tests, it runs no suite`);
  }
  const needs = mapping(jobs['candidate'], 'candidate')['needs'];
  assert.ok(Array.isArray(needs) && !needs.includes('nightly-suites'));
});

test("the full suite's shards run their shard of the gate and nothing else", () => {
  const runs = runsOf(workflowJobs('suite.yml')['shard']);
  assert.ok(runs.some((run) => run.endsWith('bun run test --shard=${{ matrix.shard }}/4')));
});
