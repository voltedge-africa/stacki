// Goal: catch release setup regressions on any host before GitHub allocates runners.
// Method: parse the actual workflows and package configuration, check the browser suites' setup,
// AppImage launch context, signing policy, and Windows checkout line endings.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import { parse } from 'yaml';
import { list, record, text } from '#dist/shared/core/boundary.js';

function workflowJobs(file: string): Record<string, unknown> {
  const source = readFileSync(file, 'utf8');
  assert.ok(source.length < 100000, 'Workflow exceeds input limit');
  const input: unknown = parse(source, { maxAliasCount: 0, uniqueKeys: true });
  return record(record(input)['jobs']);
}

function jobSteps(job: unknown): readonly Record<string, unknown>[] {
  const steps = list(record)(record(job)['steps']);
  assert.ok(steps.length <= 100, 'Workflow step count exceeds limit');
  return steps;
}

function command(step: Readonly<Record<string, unknown>>): string {
  return text(step['run'] ?? '');
}

/** The gate step of a job: the one that runs `bun run test`, with whatever flags. */
function gateStep(steps: readonly Record<string, unknown>[]): number {
  return steps.findIndex((step) => /^bun run test\b/.test(command(step)));
}

/**
 * A job that runs suites gives them a browser: the pinned Chromium is installed after the dependencies, its path is
 * named in WEBSTUDIO_BROWSER, and the gate runs with WEBSTUDIO_REQUIRE_BROWSER=1 so a missing browser fails rather than skips.
 */
function verifyBrowserSteps(steps: readonly Record<string, unknown>[]): void {
  const gate = gateStep(steps);
  assert.ok(gate >= 0, 'the job runs the gate');
  const install = steps.findIndex((step) => command(step) === 'bun install --frozen-lockfile');
  assert.ok(install >= 0 && install < gate, 'the dependencies are installed before the gate');
  const before = steps.slice(install + 1, gate).map(command);
  assert.ok(before.some((line) => line === 'npx playwright install --with-deps chromium'), 'the pinned Chromium is installed before the gate');
  assert.ok(
    before.some((line) => line.includes('WEBSTUDIO_BROWSER=') && line.includes('$GITHUB_ENV')),
    'its path is named for the gate',
  );
  assert.equal(record(steps[gate]?.['env'] ?? {})['WEBSTUDIO_REQUIRE_BROWSER'], '1', 'a missing browser fails the gate');
}

/** No suite opens a window any more: nothing gives the gate a virtual display or Electron's setuid sandbox. */
function verifyNoWindowSetup(steps: readonly Record<string, unknown>[]): void {
  for (const step of steps) {
    assert.doesNotMatch(command(step), /xvfb-run[^\n]*bun run test|chrome-sandbox/, command(step));
  }
}

test('the jobs that run suites give them the pinned Chromium and require it; no gate job sets up a display', () => {
  const check = workflowJobs('.github/workflows/check.yml');
  const suite = workflowJobs('.github/workflows/suite.yml');
  const publish = workflowJobs('.github/workflows/publish-create-webstudio.yml');
  for (const job of [suite['shard'], publish['build']]) {
    const steps = jobSteps(job);
    verifyBrowserSteps(steps);
    verifyNoWindowSetup(steps);
    // Reproduce the missing install, the install after the gate, and the requirement dropped.
    const installs = steps.filter((step) => command(step).startsWith('npx playwright install'));
    const withoutInstall = steps.filter((step) => !installs.includes(step));
    assert.throws(() => verifyBrowserSteps(withoutInstall));
    assert.throws(() => verifyBrowserSteps([...withoutInstall, ...installs]));
    assert.throws(() => verifyBrowserSteps(steps.map((step) => (gateStep([step]) === 0 ? { ...step, env: {} } : step))));
  }
  for (const job of [suite['static'], suite['studio'], check['static']]) {
    verifyNoWindowSetup(jobSteps(job));
  }
  assert.throws(() => verifyNoWindowSetup([{ run: 'xvfb-run --auto-servernum bun run test' }]));
});

test('extracted AppImage smoke launches with APPDIR supplied by the missing FUSE runtime', () => {
  const jobs = workflowJobs('.github/workflows/candidate.yml');
  const launch = jobSteps(jobs['build-linux']).find((step) => command(step).includes('squashfs-root/AppRun'));
  assert.ok(launch, 'The extracted AppImage launcher must be exercised');
  const source = command(launch);
  const environment = source.indexOf('export APPDIR="$(realpath squashfs-root)"');
  assert.ok(environment >= 0, 'Extraction bypasses FUSE: export APPDIR before launching AppRun');
  assert.ok(environment < source.indexOf('linuxSmoke.js'), 'APPDIR must precede the smoke launch');
  assert.match(source, /export APPIMAGE=/);
});

test('Windows certificates remain optional while Mac signing stays required', () => {
  const input: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
  const build = record(record(input)['build']);
  assert.equal(record(build['win'])['forceCodeSigning'], false);
  assert.equal(record(build['mac'])['forceCodeSigning'], true);
  assert.equal(record(build['mac'])['notarize'], true);
  const jobs = workflowJobs('.github/workflows/candidate.yml');
  const commands = jobSteps(jobs['build-windows']).map(command).join('\n');
  assert.match(commands, /electron-builder --win/);
  assert.doesNotMatch(commands, /IsNullOrWhiteSpace|WIN_CSC_\w+ is missing|forceCodeSigning=true/);
});

test('Windows checkouts preserve source LF endings before formatting checks', () => {
  const attributes = readFileSync('.gitattributes', 'utf8');
  assert.match(attributes, /^\*\s+text=auto\s+eol=lf\s*$/m);
});

test('only the promotion uploads, and it creates the draft before its single upload step', () => {
  // Three parallel electron-builder jobs once each created a draft (v1.2.2): uploads need one target.
  // Now the candidate builds never upload, and one promotion step creates the draft, then uploads.
  const candidate = workflowJobs('.github/workflows/candidate.yml');
  for (const [name, job] of Object.entries(candidate)) {
    assert.doesNotMatch(jobSteps(job).map(command).join('\n'), /gh release (create|upload|edit)|--publish always/, `${name} must not publish`);
  }
  const promote = jobSteps(workflowJobs('.github/workflows/release.yml')['publish']);
  const uploads = promote.filter((step) => command(step).includes('gh release upload'));
  assert.equal(uploads.length, 1, 'one upload step');
  const upload = command(uploads[0] ?? {});
  assert.ok(upload.indexOf('gh release view "$TAG" --repo voltedge-africa/webstudio-releases') >= 0);
  assert.ok(upload.indexOf('--draft') < upload.indexOf('gh release upload'), 'the draft exists before the upload');
});

test('create-webstudio publishing checks npm trusted publishing before the long test run', () => {
  const jobs = workflowJobs('.github/workflows/publish-create-webstudio.yml');
  const steps = jobSteps(jobs['preflight']);
  const probe = steps.findIndex((step) => command(step).includes('/-/npm/v1/oidc/token/exchange/package/create-webstudio'));
  assert.ok(probe >= 0, 'The OIDC exchange probe must exist');
  assert.equal(record(jobs['build'])['needs'], 'preflight', 'The probe must fail before ten minutes of tests');
  assert.ok(jobSteps(jobs['build']).some((step) => command(step).includes('bun run test')));
  assert.doesNotMatch(command(steps[probe] ?? {}), /cat "\$\{?jwt|echo "\$\{?jwt\}"(?!.*add-mask)/);
});
