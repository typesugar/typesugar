/**
 * Which files import which, for what a file's output depends on beyond the
 * types it sees.
 */

import * as ts from "typescript";

/**
 * Every module specifier a file depends on: import/export-from declarations,
 * `import x = require("...")`, and `import("...")`/`require("...")` calls
 * anywhere in the file.
 */
export function collectModuleSpecifiers(sf: ts.SourceFile): string[] {
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specs.push(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
  };
  // Explicit stack, not recursion: a deeply nested expression (e.g. a
  // 10k-term `1 + 1 + ...` chain) would overflow the call stack.
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const node = stack.pop()!;
    visit(node);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return specs;
}

/**
 * The files whose JavaScript may be out of date though no type they see
 * changed: those that import, directly or not, a file of an `@opaque` type's
 * module that did. Whether `Num(5)` is erased depends on the body of `Num`, and
 * `Five` on its value, and neither is in a declaration, which is all that
 * TypeScript's watch looks at when it picks the files to emit again.
 *
 * @param previous the program before the change; without one, every such file
 */
export function filesToEmitAgain(
  previous: ts.Program | undefined,
  program: ts.Program
): ts.SourceFile[] {
  const isOwn = (sf: ts.SourceFile): boolean =>
    !sf.isDeclarationFile && !program.isSourceFileFromExternalLibrary(sf);
  const files = program.getSourceFiles().filter(isOwn);
  const isOpaqueModule = (sf: ts.SourceFile): boolean => sf.text.includes("@opaque");
  if (!files.some(isOpaqueModule)) return [];
  const changed = files.filter((sf) => previous?.getSourceFile(sf.fileName) !== sf);
  if (changed.length === 0) return [];

  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  const options = program.getCompilerOptions();
  const directory = program.getCurrentDirectory();
  const cache = ts.createModuleResolutionCache(directory, (f) => f, options);
  for (const sf of files) {
    for (const specifier of collectModuleSpecifiers(sf)) {
      const { resolvedModule } = ts.resolveModuleName(
        specifier,
        sf.fileName,
        options,
        ts.sys,
        cache,
        undefined,
        sf.impliedNodeFormat
      );
      const target = resolvedModule && program.getSourceFile(resolvedModule.resolvedFileName);
      if (!target || !isOwn(target)) continue;
      importers.set(target, [...(importers.get(target) ?? []), sf]);
    }
  }
  const importing = (sf: ts.SourceFile): Set<ts.SourceFile> => {
    const found = new Set<ts.SourceFile>();
    const stack = [sf];
    while (stack.length > 0) {
      for (const importer of importers.get(stack.pop()!) ?? []) {
        if (!found.has(importer)) stack.push(importer);
        found.add(importer);
      }
    }
    return found;
  };
  const out = new Set<ts.SourceFile>();
  for (const sf of changed) {
    const dependents = importing(sf);
    // A constructor may be declared in a file its type's module re-exports.
    if (isOpaqueModule(sf) || [...dependents].some(isOpaqueModule)) {
      for (const d of dependents) out.add(d);
    }
  }
  return [...out];
}
