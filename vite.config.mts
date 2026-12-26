import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, lazyPlugins, type Plugin } from 'vite-plus';
import react from '@vitejs/plugin-react';
import { asciiChunks } from './scripts/build/asciiChunks.mts';
import { messageCatalogs } from './scripts/build/messageCatalogs.mts';
import { withContentSecurityPolicy } from './scripts/build/rendererCsp.mts';
import { steadyImports } from './scripts/build/steadyImports.mts';
import { runTasks } from './scripts/gate/runTasks.mts';
import { testConfig } from './scripts/gate/testConfig.mts';
import { formatConfig } from './scripts/policy/formatConfig.mts';
import { lintConfig } from './scripts/policy/lintConfig.mts';

// The main window's Content Security Policy, in the built page only (scripts/build/rendererCsp.mts says what it allows
// and why): `vp dev` serves Vite's own inline scripts, which it would refuse.
const rendererContentSecurityPolicy: Plugin = {
  name: 'webstudio-renderer-csp',
  apply: 'build',
  transformIndexHtml: { order: 'post', handler: (html) => withContentSecurityPolicy(html) },
};

// This checkout's agent folder, as a watcher glob. `.claude/worktrees` holds hundreds of whole checkouts (millions
// of files) the development server must never watch. Anchored here so a server started inside a worktree still
// watches its own files.
const agentFolder = fileURLToPath(new URL('./.claude', import.meta.url))
  .split(path.sep)
  .join('/')
  .replace(/[\\()[\]{}*?!]/g, '\\$&');

export default defineConfig({
  // The gates' settings live with the other gate files.
  fmt: formatConfig,
  lint: lintConfig,
  // The gate's static checks as cached tasks (scripts/gate/runTasks.mts).
  run: runTasks,
  // Only for a test run (Vitest sets VITEST before it reads this file): it lists every suite, from the built scripts.
  ...(process.env['VITEST'] === undefined ? {} : { test: testConfig(process.env) }),
  // Lazy, so the Vite+ commands that only read settings from this file (`vp run`, `vp install`) load no plugin.
  plugins: lazyPlugins(() => [react(), messageCatalogs, steadyImports, asciiChunks, rendererContentSecurityPolicy]),
  base: './',
  server: {
    port: 49653,
    strictPort: true,
    watch: { ignored: [`${agentFolder}/**`] },
  },
  // Dictation's Whisper worker (src/features/ai/voice/whisperWorker.ts) imports Transformers.js lazily, which
  // needs an ES module worker; the capture worklet is bundled the same way (`?worker&url`).
  worker: {
    format: 'es',
  },
  // Transformers.js and ONNX Runtime locate their WebAssembly next to their own files; pre-bundling them
  // into .vite/deps would move those files away. They load only when dictation starts, so skipping the
  // pre-bundle costs the development server nothing at startup.
  optimizeDeps: {
    // The renderer has one page. Left to itself the scan reads every HTML file in the repository, and
    // Studio's demo template (studio/demo/index.html) names its scripts by a placeholder its own build
    // fills in, so the scan failed on it and skipped pre-bundling at every start.
    entries: ['index.html'],
    exclude: ['@huggingface/transformers', 'onnxruntime-web'],
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    // The renderer only ever runs in this app's own Electron, so nothing needs lowering for older browsers. Vite 6's
    // default target was older than ES2021, so it rewrote `||=`, and rewriting it while minifying dropped a variable
    // declaration inside xterm: the first program to ask which terminal modes exist (Codex 0.171) crashed the parser
    // and its terminal never drew again.
    target: 'es2022',
  },
});
