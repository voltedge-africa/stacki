// What a Studio release carries. `demo/` is not here on purpose: the static demo ships
// as separate release assets, so an install can never contain it (test/demoRelease.test.ts).
export const RELEASE_DIRECTORIES = ['src', 'scripts', 'vendor', 'docs', 'templates'] as const satisfies readonly string[];

// Files inside the release directories that only the repository uses. Each costs a file against
// the count installed clients enforce (releaseBundle.ts), and nothing an install runs or type
// checks imports them; demoRelease.test.ts holds that no shipped file imports one.
//   - buildDemoAssets.ts and demoAssets.ts build the demo, which imports from `demo/`; an install
//     has no `demo/`, so shipping the builder would fail its type check (1.0.16 caught this).
//   - createWebstudio/ is the create-webstudio package; the root build bundles it for npm.
//   - auditStyleParity.ts compares against an upstream Webstudio checkout an install does not have.
//   - The release tooling (release*.ts and the tracking scan it runs) builds this file; an
//     install updates from a release and never builds one (projectScripts.ts has no such step).
//   - The vendored lint rules and their allowlist are read only by eslint.config.ts, which the
//     release does not carry, and an install's scripts have no lint step (projectScripts.ts).
//   - The vendored studioAuthConfigFile.ts is imported only by createWebstudio/.
//   - architecture.md, style-panel-parity.md and releases.md describe how this repository is built,
//     audited and released.
//   - githubUserSearchClient.ts has no importer yet: Studio does not offer GitHub user search.
export const RELEASE_EXCLUDED_FILES = [
  'docs/architecture.md',
  'docs/releases.md',
  'docs/style-panel-parity.md',
  'scripts/auditStyleParity.ts',
  'scripts/buildDemoAssets.ts',
  'scripts/createWebstudio/cli.ts',
  'scripts/createWebstudio/options.ts',
  'scripts/createWebstudio/project.ts',
  'scripts/createWebstudio/prompter.ts',
  'scripts/createWebstudio/signIn.ts',
  'scripts/demoAssets.ts',
  'scripts/noTracking.ts',
  'scripts/noTrackingTree.ts',
  'scripts/release.ts',
  'scripts/releaseBundle.ts',
  'scripts/releaseComments.ts',
  'scripts/releaseFiles.ts',
  'src/features/roles/githubUserSearchClient.ts',
  'vendor/webstudio/scripts/eslintPlugin/noFixedUserContentCap.mts',
  'vendor/webstudio/scripts/eslintPlugin/noNativeSelect.mts',
  'vendor/webstudio/scripts/eslintPlugin/noNativeTitle.mts',
  'vendor/webstudio/shared/ipc/studioAuthConfigFile.ts',
  'vendor/webstudio/test/helpers/userContentCapAllowlist.json',
] as const satisfies readonly string[];

export const RELEASE_FILES = [
  'package.json',
  'package-lock.json',
  'Dockerfile',
  '.dockerignore',
  '.gitignore',
  'tsconfig.json',
  'tsconfig.worker.json',
  'README.md',
  'AGENTS.md',
  'LICENSE',
] as const satisfies readonly string[];
