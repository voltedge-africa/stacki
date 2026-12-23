// How Oxfmt formats the repository: the `fmt` block of vite.config.mts, which `vp fmt` reads.
// The options are the ones Prettier ran with before the move to Vite+ (width 160, single quotes),
// stated in full rather than left to a default that could change between versions (AGENTS.md §6).
// It sits in scripts/policy/ because it defines a gate: an agent edits it only with a human's
// approval (scripts/agent/core.mts).

import type { UserConfig } from 'vite-plus';

export const formatConfig: NonNullable<UserConfig['fmt']> = {
  printWidth: 160,
  tabWidth: 2,
  useTabs: false,
  semi: true,
  singleQuote: true,
  jsxSingleQuote: false,
  quoteProps: 'as-needed',
  trailingComma: 'all',
  bracketSpacing: true,
  bracketSameLine: false,
  arrowParens: 'always',
  endOfLine: 'lf',
  proseWrap: 'preserve',
  embeddedLanguageFormatting: 'auto',
  singleAttributePerLine: false,
  // Oxfmt sorts package.json by default; its key order here is authored.
  sortPackageJson: false,
  ignorePatterns: [
    // Build output and installs: generated, never hand-edited.
    'node_modules/',
    'dist/',
    'release/',
    'coverage/',
    'test/.stacki-test/',
    '**/generated/',
    // Fixtures and corpora are byte-exact inputs to round-trip tests; formatting them would change
    // what the tests measure.
    'test/fixtures/',
    'test/corpus/',
    // The lockfile is owned by Bun.
    'bun.lock',
    // Markdown is prose and tables; its line breaks are authored, not formatted.
    '*.md',
    // Studio runs its own strict checks through the combined gate.
    'studio/',
    // Pinned adapter lockfiles: their SHA-256 is pinned in electron/handlers/ai/agentRegistry.ts, so
    // a reformat would make every install refuse them.
    'resources/agents/*.lock.json',
  ],
};
