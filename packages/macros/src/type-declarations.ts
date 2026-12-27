/**
 * Questions about how a type is declared, answered from its declaration or its members.
 */
import * as ts from "typescript";

/** A type's declaration with type parameters. */
export type GenericDeclaration = (
  | ts.InterfaceDeclaration
  | ts.TypeAliasDeclaration
  | ts.ClassDeclaration
) & { readonly typeParameters: ts.NodeArray<ts.TypeParameterDeclaration> };

export function isGenericDeclaration(d: ts.Declaration): d is GenericDeclaration {
  return (
    (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) &&
    (d.typeParameters?.length ?? 0) > 0
  );
}

/**
 * The member that is the type a type function makes, `_` in
 * `interface OptionF { __kind__: unknown; _: Option<this["__kind__"]> }`.
 * Undefined for any other type.
 */
export function typeFunctionResult(type: ts.Type): ts.Symbol | undefined {
  return type.getProperty("__kind__") && type.getProperty("_");
}
