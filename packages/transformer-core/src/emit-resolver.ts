/**
 * What TypeScript's emit knows of the source, which its public types don't have.
 */

import type * as ts from "typescript";

export interface EmitResolver {
  isReferencedAliasDeclaration(node: ts.Node, checkChildren?: boolean): boolean;
  isValueAliasDeclaration(node: ts.Node): boolean;
  getJsxFactoryEntity?(location: ts.Node): ts.EntityName | undefined;
  getJsxFragmentFactoryEntity?(location: ts.Node): ts.EntityName | undefined;
}

/**
 * The emit resolver of a `program.emit()` transformation context. A context of `ts.transform()` has
 * none: there the text goes on to a compiler that sees one file at a time, like esbuild.
 */
export function emitResolverOf(context: ts.TransformationContext): EmitResolver | undefined {
  const { getEmitResolver } = context as { getEmitResolver?(): EmitResolver | undefined };
  if (typeof getEmitResolver !== "function") return undefined;
  try {
    const resolver = getEmitResolver();
    return typeof resolver?.isReferencedAliasDeclaration === "function" ? resolver : undefined;
  } catch {
    return undefined;
  }
}
