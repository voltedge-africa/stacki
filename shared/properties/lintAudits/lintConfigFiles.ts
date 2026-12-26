// The files whose change can change what the project's own lint tools check: each tool's config, Webstudio's include and
// ESLint loader, a Vite config (Oxlint's `lint` block), and package.json (a tool's key, an install). Main's project
// watcher announces a change to one of them (projectWatcher.ts) and the panel reads the tools' setup again
// (useLintAuditRunner.ts): one list, so the two sides never disagree. All of them sit at the project's root, except
// `.webstudio/audit-names.json`, the person's names for audits.

/** Whether a file, by its name or path, is one a lint tool's setup is read from. */
export function isLintConfigFile(file: string): boolean {
  const name = file.split(/[\\/]/).pop() ?? file;
  return /^(eslint\.config\.[cm]?[jt]s|\.eslintrc(\.[a-z]+)?|eslint\.webstudio\.(json|mjs)|\.oxlintrc\.jsonc?|oxlint\.config\.m?ts|vite\.config\.[cm]?[jt]s|stylelint\.config\.[cm]?[jt]s|\.stylelintrc(\.[a-z]+)?|stylelint\.webstudio\.json|\.?lighthouserc(\.[a-z]+)?|lighthouserc\.webstudio\.json|package\.json|audit-names\.json)$/.test(
    name,
  );
}
