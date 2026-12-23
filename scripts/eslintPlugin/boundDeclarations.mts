// What a named bound is set from, read from the sources: `LIMITS.treeNodesMax` is
// `PLATFORM_LIMITS.arrayLengthMax`. `no-fixed-user-content-cap` asks it whether a bound is the
// platform's own ceiling. ESLint answers that with TypeScript's checker, but Oxlint gives a plugin
// syntax only, so this follows the declarations itself: a `const` in the same module, a member of an
// object literal, and a name imported or re-exported from another module of the repository.
//
// It answers `undefined` for anything else, and the rule then reports the bound: a spelling this
// cannot follow is a finding to look at, never a cap that passes unseen.

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

interface ModuleNames {
  /** Each `const` with an initializer, at any depth; the outermost wins. */
  readonly initializers: ReadonlyMap<string, ts.Expression>;
  /** Names that live in another module: its path, and what it calls them. */
  readonly imported: ReadonlyMap<string, { readonly specifier: string; readonly name: string }>;
  /** Modules this one re-exports whole. */
  readonly reexported: readonly string[];
}

interface Bound {
  readonly file: string;
  readonly expression: ts.Expression;
}

// Names one bound may be set from before its value, and modules one name may be re-exported through.
const HOPS_MAX = 12;
const MODULE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '/index.ts'] as const;
// Lint reads each file once per run, and a file does not change under it; keyed by path and
// modification time, so a long-lived process (an editor) sees an edit.
const modules = new Map<string, { readonly modifiedMs: number; readonly names: ModuleNames }>();

/**
 * The source text of each expression `bound` is set from, nearest first. `file` is absolute and
 * `source` is its text as the linter holds it.
 */
export function boundInitializers(file: string, source: string, bound: string): readonly string[] {
  const parsed = ts.createSourceFile('bound.ts', `(${bound});`, ts.ScriptTarget.ES2022, true);
  const statement = parsed.statements[0];
  if (statement === undefined || !ts.isExpressionStatement(statement)) {
    return [];
  }
  const own = moduleNames(file, source);
  const texts: string[] = [];
  let current: Bound | undefined = { file, expression: statement.expression };
  for (let hop = 0; current !== undefined && hop < HOPS_MAX; hop += 1) {
    current = initializerOf(current, (target) => (target === file ? own : moduleOnDisk(target)));
    if (current !== undefined) {
      texts.push(current.expression.getText());
    }
  }
  return texts;
}

type ReadModule = (file: string) => ModuleNames | undefined;

// One step: the expression that sets `X`, or the member `y` of the object that sets `X`.
function initializerOf(bound: Bound, read: ReadModule): Bound | undefined {
  const expression = unwrapped(bound.expression);
  if (ts.isIdentifier(expression)) {
    return declarationOf(bound.file, expression.text, read);
  }
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) {
    return undefined;
  }
  const owner = declarationOf(bound.file, expression.expression.text, read);
  if (owner === undefined) {
    return undefined;
  }
  const object = unwrapped(owner.expression);
  if (!ts.isObjectLiteralExpression(object)) {
    return undefined;
  }
  for (const property of object.properties) {
    if (property.name === undefined || !ts.isIdentifier(property.name) || property.name.text !== expression.name.text) {
      continue;
    }
    if (ts.isPropertyAssignment(property)) {
      return { file: owner.file, expression: property.initializer };
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      return declarationOf(owner.file, property.name.text, read);
    }
  }
  return undefined;
}

// The initializer of a name as `file` sees it, through imports and re-exports.
function declarationOf(file: string, name: string, read: ReadModule): Bound | undefined {
  const pending: { readonly file: string; readonly name: string }[] = [{ file, name }];
  for (let hop = 0; hop < HOPS_MAX; hop += 1) {
    const next = pending.pop();
    if (next === undefined) {
      return undefined;
    }
    const names = read(next.file);
    if (names === undefined) {
      continue;
    }
    const expression = names.initializers.get(next.name);
    if (expression !== undefined) {
      return { file: next.file, expression };
    }
    const elsewhere = names.imported.get(next.name);
    const candidates = elsewhere === undefined ? names.reexported.map((specifier) => ({ specifier, name: next.name })) : [elsewhere];
    for (const candidate of candidates) {
      const target = moduleFile(next.file, candidate.specifier);
      if (target !== undefined) {
        pending.push({ file: target, name: candidate.name });
      }
    }
  }
  return undefined;
}

// `x as const`, `x satisfies T` and `(x)` are `x`.
function unwrapped(expression: ts.Expression): ts.Expression {
  let inner = expression;
  while (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isParenthesizedExpression(inner)) {
    inner = inner.expression;
  }
  return inner;
}

function moduleFile(importer: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) {
    return undefined;
  }
  const base = path.resolve(path.dirname(importer), specifier);
  return MODULE_SUFFIXES.map((suffix) => base + suffix).find((candidate) => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile() === true);
}

function moduleOnDisk(file: string): ModuleNames | undefined {
  const status = fs.statSync(file, { throwIfNoEntry: false });
  if (status === undefined) {
    return undefined;
  }
  const known = modules.get(file);
  if (known !== undefined && known.modifiedMs === status.mtimeMs) {
    return known.names;
  }
  const names = moduleNames(file, fs.readFileSync(file, 'utf8'));
  modules.set(file, { modifiedMs: status.mtimeMs, names });
  return names;
}

function moduleNames(file: string, source: string): ModuleNames {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const initializers = new Map<string, ts.Expression>();
  const imported = new Map<string, { readonly specifier: string; readonly name: string }>();
  const reexported: string[] = [];
  // Breadth first, so the outermost declaration of a name is the one kept. Each node is visited once.
  const pending: ts.Node[] = [parsed];
  for (let index = 0; index < pending.length; index += 1) {
    const node = pending[index];
    if (node === undefined) {
      break;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      if (!initializers.has(node.name.text)) {
        initializers.set(node.name.text, node.initializer);
      }
    } else if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imported.set(element.name.text, { specifier: node.moduleSpecifier.text, name: (element.propertyName ?? element.name).text });
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.exportClause === undefined) {
        reexported.push(node.moduleSpecifier.text);
      } else if (ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) {
          imported.set(element.name.text, { specifier: node.moduleSpecifier.text, name: (element.propertyName ?? element.name).text });
        }
      }
    }
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return { initializers, imported, reexported };
}
