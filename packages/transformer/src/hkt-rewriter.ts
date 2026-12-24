/**
 * HKT Type Reference Rewriter
 *
 * Rewrites `F<A>` → `Kind<F, A>` where F is a type parameter.
 * Runs before ts.Program creation in VirtualCompilerHost so the type checker
 * never sees the invalid `F<A>` (which would cause TS2315).
 *
 * Uses ts.createSourceFile() only — no Program, no TypeChecker.
 * Works in all environments: IDE, bundlers, tsc + ts-patch.
 */

import * as ts from "typescript";
import MagicString from "magic-string";
import type { RawSourceMap } from "@typesugar/core";

/**
 * Fast regex heuristic to check if a source file might contain HKT patterns.
 *
 * Returns true if the file could contain `F<A>` where F is a type parameter.
 * May have false positives (triggers AST walk) but MUST NOT have false negatives.
 */
export function hasHKTPatterns(source: string): boolean {
  if (!source.includes("<")) return false;
  // A standalone single uppercase letter followed by `<` is the hallmark of
  // HKT usage: F<A>, M<B>, G<X>, etc. Word boundaries ensure we don't match
  // multi-character identifiers like Array<, Promise<, Set<.
  return /\b[A-Z]\b\s*</.test(source);
}

/** Is `F<A>` rewritten in this file: TypeScript, and not a package's? */
export function isHKTSource(fileName: string): boolean {
  return /\.[cm]?tsx?$/.test(fileName) && !fileName.includes("node_modules");
}

/**
 * Rewrite HKT type references in a TypeScript source file.
 *
 * Transforms `F<A>` → `Kind<F, A>` where F is a type parameter of an
 * enclosing scope. Handles nested rewrites bottom-up and injects
 * `import type { Kind }` when needed.
 */
export function rewriteHKTTypeReferences(
  source: string,
  fileName: string
): { code: string; map: RawSourceMap | null; changed: boolean } {
  const scriptKind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const targets = new Set<ts.TypeReferenceNode>();
  collectRewriteTargets(sourceFile, targets);

  if (targets.size === 0) {
    return { code: source, map: null, changed: false };
  }

  const s = new MagicString(source);

  // `F<` → `Kind<F, `. The arguments stay as they are, comments too: a target in
  // them has its own edit.
  for (const { typeName, typeArguments } of targets) {
    const beforeBracket = sourceFile.text.slice(typeName.end, typeArguments!.pos - 1);
    s.overwrite(
      typeName.getStart(sourceFile),
      typeArguments!.pos,
      `Kind<${typeName.getText(sourceFile)}${beforeBracket}, `
    );
  }

  if (!hasKindImport(sourceFile)) {
    injectKindImport(s, sourceFile);
  }

  // Named: a composed map leaves out what comes from a source without a name.
  const map = s.generateMap({
    hires: true,
    source: fileName,
    includeContent: true,
  }) as RawSourceMap;
  return { code: s.toString(), changed: true, map };
}

// ---------------------------------------------------------------------------
// AST helpers
// ---------------------------------------------------------------------------

/**
 * Get type parameter names declared by a node.
 */
function getTypeParameterNames(node: ts.Node): string[] {
  const names: string[] = [];

  if (
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isCallSignatureDeclaration(node) ||
    ts.isConstructSignatureDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isIndexSignatureDeclaration(node) ||
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorTypeNode(node)
  ) {
    for (const tp of node.typeParameters ?? []) {
      names.push(tp.name.text);
    }
  }

  return names;
}

/**
 * Collect type parameters visible at a given AST node by walking up parent chain.
 */
function collectEnclosingTypeParams(node: ts.Node): Set<string> {
  const params = new Set<string>();
  let current: ts.Node | undefined = node.parent;

  while (current) {
    for (const name of getTypeParameterNames(current)) {
      params.add(name);
    }
    current = current.parent;
  }

  return params;
}

/**
 * Walk the AST and collect all TypeReferenceNodes that should be rewritten.
 *
 * A node is a rewrite target when:
 * 1. It's a TypeReferenceNode with a simple Identifier (not QualifiedName)
 * 2. That identifier matches a type parameter from an enclosing scope
 * 3. It has at least one type argument
 */
function collectRewriteTargets(node: ts.Node, targets: Set<ts.TypeReferenceNode>): void {
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    if (node.typeArguments && node.typeArguments.length > 0) {
      const enclosingParams = collectEnclosingTypeParams(node);
      if (enclosingParams.has(node.typeName.text)) {
        targets.add(node);
      }
    }
  }

  ts.forEachChild(node, (child) => collectRewriteTargets(child, targets));
}

// ---------------------------------------------------------------------------
// Import injection
// ---------------------------------------------------------------------------

/**
 * Does the file already bind the name `Kind` at top level -- an import of
 * `Kind` from ANY module (@typesugar/type-system, @typesugar/fp,
 * @typesugar/std, a local "./hkt", ...) or its own declaration? Then the
 * rewritten `Kind<F, A>` refers to that binding and injecting another import
 * would be a duplicate identifier (TS2300). A namespace import
 * (`import * as fp from "@typesugar/fp"`) does NOT bind `Kind`, so the
 * import must still be injected (review finding #14).
 */
function hasKindImport(sourceFile: ts.SourceFile): boolean {
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name?.text === "Kind") return true;
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const specifier of clause.namedBindings.elements) {
          if (specifier.name.text === "Kind") return true;
        }
      }
    } else if (ts.isImportEqualsDeclaration(stmt)) {
      if (stmt.name.text === "Kind") return true;
    } else if (
      (ts.isTypeAliasDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isClassDeclaration(stmt)) &&
      stmt.name?.text === "Kind"
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Inject `import type { Kind } from "@typesugar/type-system"` into the file.
 */
function injectKindImport(s: MagicString, sourceFile: ts.SourceFile): void {
  const importLine = 'import type { Kind } from "@typesugar/type-system";';

  // Find the end of the last import declaration
  let lastImportEnd = -1;
  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt)) {
      lastImportEnd = stmt.getEnd();
    }
  }

  if (lastImportEnd >= 0) {
    s.appendLeft(lastImportEnd, "\n" + importLine);
    return;
  }
  // `#!` and `// @ts-nocheck` count only above the code.
  const { text } = sourceFile;
  const shebang = ts.getShebang(text)?.length ?? 0;
  const comments = ts.getLeadingCommentRanges(text, shebang) ?? [];
  const noCheck = comments.filter(({ pos, end }) => /@ts-nocheck/.test(text.slice(pos, end)));
  const at = noCheck.at(-1)?.end ?? shebang;
  if (at > 0) s.appendLeft(at, "\n" + importLine);
  else s.prepend(importLine + "\n");
}
