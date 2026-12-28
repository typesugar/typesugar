/**
 * Questions about how a type is declared, answered from its declaration or its members.
 */
import * as ts from "typescript";
import { declaringFiles, packageNameOfSourceFile, sameTypeclassDeclaration } from "@typesugar/core";

export type TypeDeclaration =
  | ts.InterfaceDeclaration
  | ts.ClassDeclaration
  | ts.TypeAliasDeclaration;

/** Is it a declaration that `@derive` can stand on? */
export function isTypeDeclaration(node: ts.Node): node is TypeDeclaration {
  return (
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node)
  );
}

type GenericDeclaration = TypeDeclaration & {
  readonly typeParameters: ts.NodeArray<ts.TypeParameterDeclaration>;
};

export function isGenericDeclaration(decl: ts.Declaration): decl is GenericDeclaration {
  return isTypeDeclaration(decl) && !!decl.typeParameters?.length;
}

/** Does the type that `decl` declares need arguments? With a default for each parameter, its name is a type. */
export function needsArguments(decl: ts.Declaration): boolean {
  return isTypeDeclaration(decl) && !!decl.typeParameters?.some((p) => !p.default);
}

/**
 * The member that is the type a type function makes, `_` in
 * `interface OptionF { __kind__: unknown; _: Option<this["__kind__"]> }`.
 * Undefined for any other type.
 */
export function typeFunctionResult(type: ts.Type): ts.Symbol | undefined {
  return type.getProperty("__kind__") && type.getProperty("_");
}

/**
 * Whether two symbols are one declaration: the same symbol, or the one of that name in another
 * copy of its package (a second installed version, or the other half of a dual build).
 */
export function isSameDeclaration(a: ts.Symbol, b: ts.Symbol): boolean {
  if (a === b) return true;
  if (a.name !== b.name) return false;
  if (sameTypeclassDeclaration(a, b)) return true;
  const [one, other] = [installedPackageOf(a), installedPackageOf(b)];
  return !!one && !!other && one.name === other.name && one.folder !== other.folder;
}

/** The package under `node_modules` that declares `symbol`: its own name, and its folder. */
function installedPackageOf(symbol: ts.Symbol): { name: string; folder: string } | undefined {
  for (const file of declaringFiles(symbol)) {
    const folder = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(file.fileName)?.[0];
    const name = folder && packageNameOfSourceFile(file);
    if (name) return { name, folder };
  }
  return undefined;
}
