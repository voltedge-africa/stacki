// Fast feedback before launching development: use the same tools as CI. Every
// step is a compiler, a linter, a formatter or a static scan; none starts a test
// runner, a build or an Electron window. The repository policy step includes the
// test source path scan (sourcePathScan.mts).
import path from 'node:path';
import { repositoryRoot, runLint, runTypeCheck } from './checks.mts';
import { runChild, type ChildResult } from './child.mts';
import { checkStudio } from './studioChecks.mts';

const root = repositoryRoot();
const typesOnly = process.argv.includes('--types');
const checks: readonly {
  readonly name: string;
  readonly run: () => ChildResult;
}[] = [
  { name: 'TypeScript (all Desktop build targets)', run: () => runTypeCheck(root) },
  ...(typesOnly
    ? []
    : [
        { name: 'Lint', run: () => runLint(root, ['.']) },
        {
          name: 'Format',
          run: () => runChild(process.execPath, [path.join(root, 'scripts/policy/formatTree.mts'), '--check'], { cwd: root }),
        },
        {
          name: 'Repository policy',
          run: () => runChild(process.execPath, ['scripts/policy/scan.mts'], { cwd: root }),
        },
        { name: 'Studio compiler, lint and formatting', run: () => checkStudio(root, 'check') },
      ]),
];

for (const check of checks) {
  console.log(`[check:local] ${check.name}`);
  const result = check.run();
  if (result.status !== 0) {
    console.error(result.stdout + result.stderr);
    process.exitCode = 1;
    break;
  }
}
