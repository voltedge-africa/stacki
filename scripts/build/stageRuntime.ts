// Keep the runtime self-contained: icons and lockfiles are authored assets, copied beside
// compiled code so development and packaged paths stay identical. The content workers join them
// here rather than through electron/tsconfig.json: they run inside the user's project as ES
// modules, and that program emits CommonJS.
import fileSystemPromises = require('node:fs/promises');
import path = require('node:path');
import typescript = require('typescript');
import { repositoryRoot } from '../lib/repoRoot';
import { writeLinuxInstaller } from '../release/linuxInstaller';

const root = repositoryRoot();
const CONTENT_WORKERS = 'electron/content/workers';
const contentWorkers = ['bundleConfig', 'introspect', 'sanityStudioTypes', 'schemaTools', 'stubAstroContent', 'stubAstroLoaders'] as const;
// An explicit inventory bounds the copy and excludes signing material.
const files = [
  // The AI panel's pinned adapter lockfiles (electron/handlers/ai/agentRegistry.ts).
  'resources/agents/claude-agent-acp.lock.json',
  'resources/agents/codex-acp.lock.json',
  'resources/icon-dock.png',
  'resources/icon.icns',
  'resources/icon.ico',
  'resources/icon.png',
] as const;

// TypeScript's `lib.*.d.ts`, for the code editor's type checker. The packager leaves every `.d.ts` out of the app, so
// they are copied with another ending (electron/lib/codeIntel/typeFiles.ts reads them back).
const TYPESCRIPT_LIBRARIES_MAX = 400;

async function stageTypeScriptLibraries(): Promise<void> {
  const source = path.resolve(root, 'node_modules/typescript/lib');
  const target = path.resolve(root, 'dist/electron/typescript-lib');
  const libraries = (await fileSystemPromises.readdir(source)).filter((name) => /^lib(\..+)?\.d\.ts$/.test(name));
  if (libraries.length === 0 || libraries.length > TYPESCRIPT_LIBRARIES_MAX) {
    throw new Error(`Expected TypeScript's library files in ${source}; found ${libraries.length}.`);
  }
  await fileSystemPromises.mkdir(target, { recursive: true });
  for (const name of libraries) {
    await fileSystemPromises.copyFile(path.join(source, name), path.join(target, `${name}.txt`));
  }
}

// A worker as the project's Node runs it: the same module without its types, its imports of the other workers ending
// in `.mjs`. `tsc` checks the sources with the rest of the main process; this only takes the types off.
async function stageContentWorkers(): Promise<void> {
  const target = path.resolve(root, 'dist', CONTENT_WORKERS);
  await fileSystemPromises.mkdir(target, { recursive: true });
  for (const name of contentWorkers) {
    const source = path.resolve(root, CONTENT_WORKERS, `${name}.mts`);
    const { outputText } = typescript.transpileModule(await fileSystemPromises.readFile(source, 'utf8'), {
      fileName: source,
      compilerOptions: {
        target: typescript.ScriptTarget.ES2022,
        module: typescript.ModuleKind.ESNext,
        rewriteRelativeImportExtensions: true,
        verbatimModuleSyntax: true,
      },
    });
    await fileSystemPromises.writeFile(path.join(target, `${name}.mjs`), outputText);
  }
}

async function main(): Promise<void> {
  await stageContentWorkers();
  for (const file of files) {
    const target = path.resolve(root, 'dist', file);
    await fileSystemPromises.mkdir(path.dirname(target), { recursive: true });
    await fileSystemPromises.copyFile(path.resolve(root, file), target);
  }
  writeLinuxInstaller(root);
  await stageTypeScriptLibraries();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
