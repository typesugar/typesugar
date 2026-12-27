/**
 * Where a derive makes something, read from the declaration's own file.
 */

import * as ts from "typescript";
import {
  ResolutionScopeTracker,
  isInDeclaration,
  isInOptedOutScope,
  scanImportsForScope,
} from "@typesugar/core";

const scopeByFile = new WeakMap<ts.SourceFile, ResolutionScopeTracker>();

/**
 * Do the derives on `decl` make nothing, because its file, or a comment on its line, switched them
 * off (`"use no typesugar"`, `"use no typesugar derive"`, or `macros`, which are all of them)?
 *
 * Asked of any file's declaration, which this pass may never expand: so it is read from the source
 * as written (CLAUDE.md "Resolving things a macro just generated", the declaration-derived shape),
 * and not from the scope that the pass keeps of the file it is in.
 */
export function isDeriveOff(decl: ts.Node): boolean {
  const file = decl.getSourceFile();
  let scope = scopeByFile.get(file);
  if (!scope) {
    scope = new ResolutionScopeTracker();
    scanImportsForScope(file, scope);
    scopeByFile.set(file, scope);
  }
  return (
    isInOptedOutScope(file, decl, scope, "derive") || isInOptedOutScope(file, decl, scope, "macros")
  );
}

/**
 * Do the derives on `decl` make values? Not where they are off, and not in a `.d.ts` or a `declare
 * namespace`, for which no JavaScript is written: a `.d.ts` declares what they made.
 */
export function isDeriveExpanded(decl: ts.Node): boolean {
  return !isInDeclaration(decl) && !isDeriveOff(decl);
}
