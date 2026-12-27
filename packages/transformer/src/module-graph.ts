/**
 * What a file of a program says about others: the modules it names, and what it
 * declares for files that don't import it. Read by both hosts that expand a file
 * again when one it rests on has changed (`pipeline.ts`, `cross-file-emit.ts`).
 */

import * as ts from "typescript";
import { resolveModuleInProgram } from "@typesugar/core";

const specifiersIn = new WeakMap<ts.SourceFile, readonly ts.StringLiteralLike[]>();

/**
 * The module specifiers in `file`: of `import`s and `export ... from`, and of
 * `import x = require()`, `import()` types and calls and `require()` calls anywhere.
 */
export function moduleSpecifiersIn(file: ts.SourceFile): readonly ts.StringLiteralLike[] {
  const known = specifiersIn.get(file);
  if (known) return known;
  const found: ts.StringLiteralLike[] = [];
  const isJs = /\.[cm]?jsx?$/.test(file.fileName);
  // Explicit stack, not recursion: a deeply nested expression (e.g. a
  // 10k-term `1 + 1 + ...` chain) would overflow the call stack.
  const stack: ts.Node[] = [file];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) found.push(specifier);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    // In JavaScript the types are in the comments: `@type {import("./t").T}`, `@import`.
    if (isJs) children.push(...((node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? []));
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  specifiersIn.set(file, found);
  return found;
}

function specifierOf(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node)) {
    return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
  }
  const isImport =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"));
  return isImport ? node.arguments[0] : undefined;
}

/**
 * The modules that `file` names in a comment and nowhere else, as an instance does that is
 * tagged `@impl import("./show.js").Show<Dot>`. To TypeScript, that file doesn't import them.
 * An example in prose counts too: at worst a file is expanded again that didn't need it.
 */
export function modulesInComments(file: ts.SourceFile): readonly string[] {
  if (!file.text.includes("import(")) return [];
  const names = new Set<string>();
  for (const [, , name] of file.text.matchAll(/\bimport\(\s*(["'])([^"'\n]+)\1\s*\)/g))
    names.add(name);
  if (names.size > 0) for (const { text } of moduleSpecifiersIn(file)) names.delete(text);
  return [...names];
}

/**
 * The module that TypeScript imports for the JSX in `file`, unwritten: `react/jsx-runtime`.
 * Undefined for a file without, or one whose JSX calls a function that is in scope.
 */
export function jsxRuntimeOf(file: ts.SourceFile, options: ts.CompilerOptions): string | undefined {
  const { jsx, jsxImportSource } = options;
  if (jsx === undefined || !/\.(?:[jt]sx|[cm]?js)$/.test(file.fileName)) return undefined;
  // A comment at the top of the file names another one.
  const top = file.text.slice(0, file.statements[0]?.getStart(file) ?? file.text.length);
  const [, own] = /@jsxImportSource\s+(\S+)/i.exec(top) ?? [];
  const [, runtime] = /@jsxRuntime\s+(\S+)/i.exec(top) ?? [];
  const isDev = jsx === ts.JsxEmit.ReactJSXDev;
  const isAutomatic =
    isDev || jsx === ts.JsxEmit.ReactJSX || !!(own ?? jsxImportSource) || runtime === "automatic";
  if (!isAutomatic || runtime === "classic") return undefined;
  return `${own ?? jsxImportSource ?? "react"}/${isDev ? "jsx-dev-runtime" : "jsx-runtime"}`;
}

/** Does `file` declare something for files that don't import it: globals, or a part of another module? */
export function declaresForOthers(file: ts.SourceFile): boolean {
  // The types leave out the mark of a CommonJS file.
  const { commonJsModuleIndicator } = file as { commonJsModuleIndicator?: ts.Node } & ts.SourceFile;
  if (commonJsModuleIndicator || file.fileName.endsWith(".json")) return false;
  const isPart = (s: ts.Statement): boolean =>
    ts.isNamespaceExportDeclaration(s) || // `export as namespace Lib`
    (ts.isModuleDeclaration(s) &&
      (ts.isStringLiteral(s.name) || (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0));
  // Every statement of a file that isn't a module; an empty one, as an editor makes it, has none.
  return file.statements.some(ts.isExternalModule(file) ? isPart : () => true);
}

const isInstalled = (file: ts.SourceFile): boolean => file.fileName.includes("node_modules");

/** The files of {@link modulesInComments}, for a file that isn't of an installed package. */
export function namedInComments(
  program: ts.Program,
  file: ts.SourceFile
): readonly ts.SourceFile[] {
  if (isInstalled(file)) return [];
  return modulesInComments(file).flatMap(
    (name) => resolveModuleInProgram(program, name, file) ?? []
  );
}

/**
 * The project's files that every file of `program` may rest on: those that
 * declare something for others, and what these import, directly or not.
 */
export function filesForAll(program: ts.Program): ReadonlySet<ts.SourceFile> {
  const checker = program.getTypeChecker();
  const found = new Set(
    program
      .getSourceFiles()
      .filter(
        (f) => !isInstalled(f) && !program.isSourceFileDefaultLibrary(f) && declaresForOthers(f)
      )
  );
  // A set takes in what is added while it is walked.
  for (const file of found) {
    for (const specifier of moduleSpecifiersIn(file)) {
      const to = checker.getSymbolAtLocation(specifier)?.declarations?.find(ts.isSourceFile);
      if (to && !isInstalled(to)) found.add(to);
    }
    for (const to of namedInComments(program, file)) if (!isInstalled(to)) found.add(to);
  }
  return found;
}
