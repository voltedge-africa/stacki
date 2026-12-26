// Run a renderer module through the app's bundler before testing it in Node.
// Temporary bundles keep tests independent of extension inference and TS emit.
import { buildSync } from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { repoPath } from './sources.ts';

// The bundle is CommonJS, so Node's own require loads it, and its cache entry is dropped after.
const require = createRequire(import.meta.url);

// `file` is a repository path: loadRenderer('src/editor/pageEdits.ts'). The module's exports are unknown here: the
// suite narrows what it uses.
export default function loadRenderer(file: string): unknown {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-renderer-module-'));
  const output = path.join(directory, 'module.cjs');
  try {
    buildSync({
      entryPoints: [repoPath(file)],
      outfile: output,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    });
    const loaded: unknown = require(output);
    return loaded;
  } finally {
    delete require.cache[output];
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
