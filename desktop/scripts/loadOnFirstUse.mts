// Makes a built server module load what it imports on first use, not when it is itself loaded.
//
// Why: the server's modules import each other at the top, as TypeScript compiles them (`const x_1 = require("./x")`),
// so loading the entry loads all of them: 1,345 files, the TypeScript compiler and every parser among them, before a
// person has opened anything. The start screen calls seven of the server's channels. A runtime keeps what it has
// loaded, so that is memory the start screen pays for the whole editor (docs/plans/thin-client.md, "Measured
// results"). Rewritten, a module is read when the first line that uses it runs, and never when none does.
//
// What is rewritten: a top-level `const name = require("…")`, bare or inside TypeScript's `__importDefault` and
// `__importStar`, becomes a function that requires on its first call and remembers the answer; every use of `name`
// becomes a call of it. What is left alone:
//
//   - `require("…")` with no name (an import for its effect), `__exportStar(require("…"), exports)`, and a
//     destructured require: those read the module where they stand, so they stay where they stand.
//   - Node's own modules: they are in the runtime already, and loading them reads no file.
//   - A name that something in the file declares again (a parameter or a local called `path`): every use would have
//     to be told apart by scope, and getting one wrong calls a string. Such an import stays as it was.
//
// What it changes for a module: nothing it can see of its own imports, since a module read late is the same module.
// What it changes for the program: the order modules are evaluated in. A module that must run at start for what it
// does when loaded is imported for its effect (`import './x'`), which this leaves alone.
//
// The edits keep every line on its line, so a stack trace of the staged server names the lines of the build.

import { isBuiltin } from 'node:module';
import * as vm from 'node:vm';
import ts from 'typescript';

/** TypeScript's wrappers around a `require` call: what `import x from` and `import * as x from` compile to. */
const IMPORT_HELPERS: ReadonlySet<string> = new Set(['__importDefault', '__importStar']);

export interface LoadOnFirstUse {
  /** The module's text, rewritten; the text given when it imports nothing by name. */
  readonly text: string;
  /** The imports now read on first use. */
  readonly deferred: number;
  /** The imports left as they were because the file declares their name again. */
  readonly redeclared: number;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface NamedImport {
  readonly statement: ts.VariableStatement;
  readonly initializer: string;
  readonly uses: Edit[];
  redeclared: boolean;
}

/**
 * Rewrites one CommonJS module of the build. Throws when the rewritten text is not a program: a build whose module
 * this cannot rewrite must stop the packaging, never ship.
 */
export function loadOnFirstUse(source: string, fileName: string): LoadOnFirstUse {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const imports = namedImports(file);
  if (imports.size === 0) {
    return { text: source, deferred: 0, redeclared: 0 };
  }
  collectUses(file, imports);
  const edits: Edit[] = [];
  let redeclared = 0;
  for (const [name, found] of imports) {
    if (found.redeclared) {
      redeclared += 1;
      continue;
    }
    // A function declaration is hoisted, so a use above the import (a cycle's function called early) still finds it.
    edits.push(...found.uses, {
      start: found.statement.getStart(file),
      end: found.statement.getEnd(),
      text: `let ${name}$; function ${name}() { return ${name}$ ??= ${found.initializer}; }`,
    });
  }
  const text = applyEdits(source, edits);
  assertProgram(text, fileName);
  return { text, deferred: imports.size - redeclared, redeclared };
}

/** The top-level `const name = require("…")` statements of a module, by name. */
function namedImports(file: ts.SourceFile): Map<string, NamedImport> {
  const imports = new Map<string, NamedImport>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) {
      continue;
    }
    const [declaration, ...others] = statement.declarationList.declarations;
    if (declaration === undefined || others.length > 0 || !ts.isIdentifier(declaration.name) || declaration.initializer === undefined) {
      continue;
    }
    const specifier = requiredSpecifier(declaration.initializer);
    if (specifier === undefined || isBuiltin(specifier)) {
      continue;
    }
    imports.set(declaration.name.text, { statement, initializer: declaration.initializer.getText(file), uses: [], redeclared: false });
  }
  return imports;
}

/** The module a `require("…")` call names, through TypeScript's import wrappers; undefined for anything else. */
function requiredSpecifier(initializer: ts.Expression): string | undefined {
  // Each turn steps into the one argument of a wrapper, so the loop ends with the expression's own nesting.
  let node = initializer;
  while (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 1) {
    const argument = node.arguments[0];
    if (argument === undefined) {
      return undefined;
    }
    if (node.expression.text === 'require') {
      return ts.isStringLiteral(argument) ? argument.text : undefined;
    }
    if (!IMPORT_HELPERS.has(node.expression.text)) {
      return undefined;
    }
    node = argument;
  }
  return undefined;
}

/** Finds every use of an import's name in the module, and marks the imports whose name is declared again. */
function collectUses(file: ts.SourceFile, imports: Map<string, NamedImport>): void {
  const own = new Set<ts.Node>([...imports.values()].map((found) => found.statement));
  // A syntax tree is as deep as the code nests, so this walk keeps its own stack: a deep file cannot overflow it.
  const pending: ts.Node[] = [file];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (own.has(node)) {
      continue;
    }
    if (!ts.isIdentifier(node)) {
      ts.forEachChild(node, (child) => {
        pending.push(child);
      });
      continue;
    }
    const found = imports.get(node.text);
    if (found === undefined) {
      continue;
    }
    const role = roleOf(node);
    if (role === 'declaration') {
      found.redeclared = true;
    } else if (role === 'shorthand') {
      found.uses.push({ start: node.getStart(file), end: node.getEnd(), text: `${node.text}: ${node.text}()` });
    } else if (role === 'use') {
      // In parentheses, so `new x.Y()` constructs `(x()).Y` and does not construct `x`.
      found.uses.push({ start: node.getStart(file), end: node.getEnd(), text: `(${node.text}())` });
    }
  }
}

type IdentifierRole = 'use' | 'shorthand' | 'declaration' | 'label';

/** What an identifier with an import's name is where it stands: a read of the import, or only the same word. */
function roleOf(node: ts.Identifier): IdentifierRole {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) {
    return 'shorthand';
  }
  if (ts.isBindingElement(parent)) {
    return parent.propertyName === node ? 'label' : 'declaration';
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent)) &&
    parent.name === node
  ) {
    return 'declaration';
  }
  if (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return 'label';
  }
  if (ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) {
    return 'label';
  }
  return 'use';
}

/** Applies edits that do not overlap, last first, so an earlier position is still the position it was. */
function applyEdits(source: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((left, right) => right.start - left.start);
  let text = source;
  for (const edit of ordered) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  return text;
}

/** Compiles the text as Node compiles a CommonJS module, without running it: a syntax error is thrown here. */
function assertProgram(text: string, fileName: string): void {
  // A leading `#!` line is legal only at the very start of a script, so it is blanked rather than wrapped.
  const body = text.startsWith('#!') ? `//${text.slice(2)}` : text;
  new vm.Script(`(function (exports, require, module, __filename, __dirname) {${body}\n})`, { filename: fileName });
}
