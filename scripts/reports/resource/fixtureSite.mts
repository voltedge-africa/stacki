// The two sites the resource report opens (scripts/reports/resourceReport.mts), generated the same every time:
//
//   reference   a small real site, the size of a starter a person has begun to fill in: what "open a project" and
//               "idle with a project open" are measured on;
//   large       a site with many pages and components and one very long page, with a Webstudio app installed: what
//               the full-load session runs on.
//
// No randomness: names and text follow from an index, so two runs measure the same site. The sites depend on Astro
// alone, linked from Studio's install the way the suites' sites are (test/helpers/linkedStudioModules.ts): each
// package is linked by name, and the site keeps its own cache folders, so nothing is written into Studio's install.
// The sizes are the report's own choice, not a limit of the editor (AGENTS.md rule 11): they are what is measured.

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SiteShape {
  readonly name: string;
  readonly pageCount: number;
  readonly componentCount: number;
  /** Sections on an ordinary page; each section is one component with a handful of elements inside. */
  readonly sectionsPerPage: number;
  /** Sections on the one long page, `/long`; 0 for a site without one. */
  readonly longPageSections: number;
  /** Whether the app of test/fixtures/apps/selection-outline is installed in the site. */
  readonly app: 'installed' | 'none';
}

export const REFERENCE_SITE: SiteShape = { name: 'reference-site', pageCount: 6, componentCount: 24, sectionsPerPage: 8, longPageSections: 0, app: 'none' };

export const LARGE_SITE: SiteShape = { name: 'large-site', pageCount: 40, componentCount: 160, sectionsPerPage: 14, longPageSections: 600, app: 'installed' };

/** The element the report clicks on the canvas, on the home page of every generated site. */
export const HEADLINE_SELECTOR = '.report-headline';
/** The id of the app a large site has installed (its manifest's). */
export const FIXTURE_APP_ID = 'selection-outline';

const GROUPS = ['layout', 'content', 'media', 'forms', 'navigation', 'commerce', 'marketing', 'utility'] as const;
const WORDS = ['north', 'river', 'amber', 'quiet', 'ledger', 'harbor', 'meadow', 'signal', 'copper', 'window', 'garden', 'thread'] as const;

export interface WrittenSite {
  readonly folder: string;
  readonly shape: SiteShape;
  /** What was written, for the report's record. */
  readonly files: number;
  readonly bytes: number;
}

export interface SiteSources {
  /** Studio's `node_modules`, which holds Astro. */
  readonly modulesFolder: string;
  /** The folder of the fixture app, copied into a site that installs it. */
  readonly appFolder: string;
}

/** Writes the site into `folder`, which is made anew. */
export function writeSite(folder: string, shape: SiteShape, sources: SiteSources): WrittenSite {
  if (!fs.existsSync(path.join(sources.modulesFolder, 'astro', 'package.json'))) {
    throw new Error(`${sources.modulesFolder} holds no Astro: run \`bun run studio:install\` first`);
  }
  fs.rmSync(folder, { recursive: true, force: true });
  let files = 0;
  let bytes = 0;
  const write = (relative: string, text: string): void => {
    const file = path.join(folder, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    files += 1;
    bytes += Buffer.byteLength(text);
  };
  write('package.json', `${JSON.stringify({ name: shape.name, type: 'module', private: true, dependencies: { astro: '*' } }, undefined, 2)}\n`);
  write('astro.config.mjs', "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n");
  write('src/styles/global.css', globalStyles());
  write('src/layouts/Base.astro', layoutSource());
  // Bounded by the shape: one file per component and per page.
  for (let index = 0; index < shape.componentCount; index += 1) {
    write(`src/components/${componentPath(index)}.astro`, componentSource(index));
  }
  for (let index = 0; index < shape.pageCount; index += 1) {
    write(`src/pages/${index === 0 ? 'index' : pageName(index)}.astro`, pageSource(index, shape, shape.sectionsPerPage));
  }
  if (shape.longPageSections > 0) {
    write('src/pages/long.astro', pageSource(shape.pageCount, shape, shape.longPageSections));
  }
  if (shape.app === 'installed') {
    const target = path.join(folder, '.webstudio', 'apps', FIXTURE_APP_ID);
    fs.cpSync(sources.appFolder, target, { recursive: true });
  }
  linkModules(sources.modulesFolder, path.join(folder, 'node_modules'));
  return { folder, shape, files, bytes };
}

/** A real folder holding a link to each of the install's packages and `.bin`: the site's caches stay its own. */
function linkModules(modulesFolder: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(modulesFolder, { withFileTypes: true })) {
    if (!entry.name.startsWith('.') || entry.name === '.bin') {
      fs.symlinkSync(path.join(modulesFolder, entry.name), path.join(target, entry.name), entry.isDirectory() ? 'dir' : 'file');
    }
  }
}

function word(index: number): string {
  return WORDS[index % WORDS.length] ?? 'north';
}

function componentName(index: number): string {
  const name = word(index);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}Block${String(index + 1)}`;
}

function componentPath(index: number): string {
  return `${GROUPS[index % GROUPS.length] ?? 'layout'}/${componentName(index)}`;
}

function pageName(index: number): string {
  return `${word(index)}-${String(index)}`;
}

function globalStyles(): string {
  const tones = WORDS.map((name, index) => `  --tone-${name}: hsl(${String((index * 30) % 360)} 60% 45%);`).join('\n');
  return `:root {\n  --space: 1rem;\n  --radius: 0.5rem;\n  --text: #1c1c1c;\n  --surface: #ffffff;\n${tones}\n}\n\nbody {\n  margin: 0;\n  color: var(--text);\n  background: var(--surface);\n  font-family: system-ui, sans-serif;\n}\n\n.wrap {\n  max-width: 72rem;\n  margin-inline: auto;\n  padding: calc(var(--space) * 2);\n}\n`;
}

function layoutSource(): string {
  return `---
import '../styles/global.css';

interface Props {
  title: string;
}

const { title } = Astro.props;
---

<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{title}</title>
  </head>
  <body>
    <header class="site-header wrap">
      <a class="site-name" href="/">Report site</a>
      <nav class="site-nav">
        <a href="/">Home</a>
        <a href="/${pageName(1)}">${word(1)}</a>
        <a href="/${pageName(2)}">${word(2)}</a>
      </nav>
    </header>
    <main class="wrap">
      <slot />
    </main>
    <footer class="site-footer wrap">
      <p>A site generated for measuring.</p>
    </footer>
  </body>
</html>

<style>
  .site-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .site-nav {
    display: flex;
    gap: var(--space);
  }
</style>
`;
}

function componentSource(index: number): string {
  const tone = word(index);
  const block = `block-${String(index + 1)}`;
  return `---
interface Props {
  title: string;
  text?: string;
  tone?: 'plain' | 'strong';
  items?: string[];
}

const { title, text = 'A paragraph of ordinary length that says what this block is for.', tone = 'plain', items = ['First', 'Second', 'Third'] } = Astro.props;
---

<section class:list={['${block}', tone]}>
  <h2 class="${block}-title">{title}</h2>
  <p class="${block}-text">{text}</p>
  <ul class="${block}-list">
    {items.map((item) => <li class="${block}-item">{item}</li>)}
  </ul>
  <a class="${block}-link" href="#${block}">Read more</a>
</section>

<style>
  .${block} {
    padding: calc(var(--space) * 2);
    border-radius: var(--radius);
    border: 1px solid var(--tone-${tone});
    margin-block: var(--space);
  }

  .${block}.strong {
    background: var(--tone-${tone});
    color: var(--surface);
  }

  .${block}-list {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--space);
    padding: 0;
    list-style: none;
  }

  .${block}-link {
    color: inherit;
  }
</style>
`;
}

function pageSource(pageIndex: number, shape: SiteShape, sectionCount: number): string {
  // A page uses as many different components as it has sections, up to all the site has.
  const usedCount = Math.min(sectionCount, shape.componentCount);
  const used = Array.from({ length: usedCount }, (_, offset) => (pageIndex * 3 + offset) % shape.componentCount);
  const unique = [...new Set(used)];
  const imports = unique.map((component) => `import ${componentName(component)} from '../components/${componentPath(component)}.astro';`).join('\n');
  const sections = Array.from({ length: sectionCount }, (_, section) => {
    const component = unique[section % unique.length] ?? 0;
    const tone = section % 4 === 0 ? ' tone="strong"' : '';
    return `  <${componentName(component)} title="${word(section + pageIndex)} section ${String(section + 1)}"${tone} />`;
  }).join('\n');
  const title = pageIndex === 0 ? 'Home' : pageIndex === shape.pageCount ? 'Long page' : `${word(pageIndex)} ${String(pageIndex)}`;
  return `---
import Base from '../layouts/Base.astro';
${imports}
---

<Base title="${title}">
  <h1 class="${HEADLINE_SELECTOR.slice(1)}">${title}</h1>
  <p class="lede">The first paragraph of the page, long enough to wrap on a narrow screen.</p>
${sections}
</Base>
`;
}
