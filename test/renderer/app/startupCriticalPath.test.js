// Goal: the first bundle stays small. The modules that only a project window or a closed dialog need (the editor shell,
// Settings, the panels) are reached by dynamic import only, so a cold start parses none of them (docs/startup.md).
// Method: the real renderer entry is bundled with esbuild with code splitting and its metafile gives the entry chunk's
// STATIC import closure, which must not contain the heavy modules; the same closure must still reach the start screen,
// so the check cannot pass by bundling nothing.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');

const HEAVY = [
  'src/app/shell/AppShell.tsx',
  'src/app/settings/Settings.tsx',
  'src/features/ai/AiPanel.tsx',
  'src/features/style/StylePanel.tsx',
  'src/features/code/CodePanel.tsx',
  'src/features/audits/AuditsPanel.tsx',
  'src/features/projectSettings/ProjectSettingsPanel.tsx',
  'src/features/cms/CmsPanel.tsx',
  'src/features/terminal/TerminalPane.tsx',
  'src/features/apps/marketplace/MarketplaceView.tsx',
];

test('the entry chunk statically imports none of the heavy modules', async () => {
  const result = await esbuild.build({
    entryPoints: [repoPath('src/main.tsx')],
    bundle: true,
    splitting: true,
    format: 'esm',
    write: false,
    outdir: 'out',
    metafile: true,
    logLevel: 'silent',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl', '.wasm': 'empty', '.glsl': 'text', '.frag': 'text', '.vert': 'text' },
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  });
  const outputs = result.metafile.outputs;
  const entryKey = Object.keys(outputs).find((key) => outputs[key].entryPoint?.endsWith('src/main.tsx'));
  assert.ok(entryKey, 'the entry chunk exists');
  const seen = new Set();
  const stack = [entryKey];
  const included = new Set();
  while (stack.length > 0) {
    const key = stack.pop();
    if (seen.has(key)) {
      continue;
    }
    assert.ok(seen.size < 500, 'the chunk walk is bounded');
    seen.add(key);
    Object.keys(outputs[key].inputs).forEach((input) => included.add(input));
    for (const edge of outputs[key].imports) {
      if (edge.kind === 'import-statement' && outputs[edge.path] !== undefined) {
        stack.push(edge.path);
      }
    }
  }
  assert.ok(included.has('src/app/App.tsx'), 'the closure reaches the app, so the check is not vacuous');
  assert.ok(included.has('src/app/shell/WelcomeView.tsx'), 'the start screen is in the first bundle');
  for (const heavy of HEAVY) {
    assert.ok(!included.has(heavy), `${heavy} loads on demand, not in the first bundle`);
  }
});
