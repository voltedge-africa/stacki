// Goal: catch manifest/lockfile drift without trusting the developer's node_modules.
// Method: Studio and its fixture site install with npm, so npm plans a clean install of each in a
// disposable directory for every release target. The root installs with Bun, whose dry run accepts a
// lockfile that no longer matches the manifest: Bun resolves the lockfile again instead, and a
// matching one comes back byte for byte (one file holds every platform's packages). Nothing here
// downloads a package or runs a lifecycle script.
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';

const INPUTS = [
  ['studio/package.json', 'studio/package-lock.json'],
  ['studio/test/fixtures/site/package.json', 'studio/test/fixtures/site/package-lock.json'],
] as const;
const BUN_FILES = ['package.json', 'bun.lock', 'bunfig.toml'] as const;
const TARGETS = [
  { os: 'darwin', cpu: 'arm64' },
  { os: 'darwin', cpu: 'x64' },
  { os: 'win32', cpu: 'x64' },
  { os: 'linux', cpu: 'x64' },
] as const;

/** The lockfile Bun resolves for a manifest, starting from the committed one, or undefined when it cannot. */
function resolvedBunLockfile(manifest: string): string | undefined {
  const active = process.env['npm_execpath'];
  const bun = active !== undefined && /(?:^|[\\/])bun(?:\.exe)?$/.test(active) ? active : 'bun';
  const directory = mkdtempSync(join(tmpdir(), 'webstudio-bun-lockfile-'));
  try {
    for (const file of BUN_FILES) {
      copyFileSync(file, join(directory, file));
    }
    writeFileSync(join(directory, 'package.json'), manifest);
    const result = spawnSync(bun, ['install', '--lockfile-only', '--ignore-scripts', '--offline'], { cwd: directory, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.error, undefined, `bun: ${String(result.error)}`);
    return result.status === 0 ? readFileSync(join(directory, 'bun.lock'), 'utf8') : undefined;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('bun.lock is the lockfile package.json resolves to, and a changed manifest is noticed', () => {
  const manifest = readFileSync('package.json', 'utf8');
  const committed = readFileSync('bun.lock', 'utf8');
  assert.equal(resolvedBunLockfile(manifest), committed, 'run `bun install` and commit bun.lock');
  const changed = manifest.replace(/"react": "[^"]+"/, '"react": "^17.0.0"');
  assert.notEqual(changed, manifest);
  assert.notEqual(resolvedBunLockfile(changed), committed);
});

for (const [manifest, lockfile] of INPUTS) {
  test(`${manifest} has a clean npm install plan for every release target`, () => {
    // Under `bun run` this names Bun's own binary, and outside a package script nothing at all. In both
    // cases use the npm on PATH, the one a person installing Studio runs.
    const active = process.env['npm_execpath'];
    const npmCLI = active !== undefined && /\.c?js$/.test(active) ? active : undefined;
    const executable = npmCLI === undefined ? 'npm' : process.execPath;
    const directory = mkdtempSync(join(tmpdir(), 'webstudio-clean-install-'));
    try {
      copyFileSync(manifest, join(directory, 'package.json'));
      copyFileSync(lockfile, join(directory, 'package-lock.json'));
      for (const target of TARGETS) {
        const result: SpawnSyncReturns<string> = spawnSync(
          executable,
          [
            ...(npmCLI === undefined ? [] : [npmCLI]),
            'ci',
            '--dry-run',
            '--ignore-scripts',
            '--offline',
            '--no-audit',
            '--no-fund',
            '--include=dev',
            '--include=optional',
            `--os=${target.os}`,
            `--cpu=${target.cpu}`,
          ],
          {
            cwd: directory,
            encoding: 'utf8',
            timeout: 60000,
            maxBuffer: 2_000_000,
            shell: npmCLI === undefined && process.platform === 'win32',
          },
        );
        assert.equal(result.error, undefined, `${manifest}: ${String(result.error)}`);
        assert.equal(result.status, 0, `${manifest} (${target.os}/${target.cpu}):\n${result.stderr}\n${result.stdout}`);
      }
      assert.deepEqual(readFileSync(join(directory, 'package-lock.json')), readFileSync(lockfile));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
