/**
 * Is a type a refined type?
 *
 * `Refined<Base, Brand>` (`@typesugar/type-system`) is `Base` with a property
 * no value has: `readonly [__refined__]: Brand`. The contracts prover takes
 * facts from such types and the cast check guards the ways into them, so both
 * ask this one question. If they disagreed, a type could give facts that
 * nothing guards.
 *
 * The property is found by its declaration, `[__refined__]`, or `__refined__`
 * in a hand-written shape: its symbol's own name carries a checker id.
 */

import * as ts from "typescript";
import { packageNameOfFile } from "./package-identity.js";

/** The declarations of `property` that are written `[key]`, or `key`. */
function declaredAs(property: ts.Symbol, key: string): readonly ts.Declaration[] {
  if (!property.name.includes(key)) return [];
  return (property.declarations ?? []).filter((declaration) => {
    if (!ts.isPropertySignature(declaration) && !ts.isPropertyDeclaration(declaration)) {
      return false;
    }
    const name = ts.isComputedPropertyName(declaration.name)
      ? declaration.name.expression
      : declaration.name;
    return ts.isIdentifier(name) && name.text === key;
  });
}

const isOptional = (property: ts.Symbol): boolean =>
  (property.flags & ts.SymbolFlags.Optional) !== 0;

const isBrand = (property: ts.Symbol): boolean => declaredAs(property, "__refined__").length > 0;

/** Only the package whose constructors do the freezing can say that a value is frozen. */
const isFrozenMark = (property: ts.Symbol): boolean =>
  declaredAs(property, "__frozen__").some(
    (d) => packageNameOfFile(d.getSourceFile().fileName) === "@typesugar/type-system"
  );

function propertyOf(type: ts.Type, is: (property: ts.Symbol) => boolean): ts.Symbol | undefined {
  if (type.isUnion()) return undefined;
  const parts = type.isIntersection() ? type.types : [type];
  for (const part of parts) {
    if (!(part.flags & ts.TypeFlags.Object)) continue;
    const found = part.getProperties().find(is);
    if (found) return found;
  }
  return undefined;
}

/** The brand property of `type`, if it is a refined type. Not of a union: ask of each member. */
export function refinedBrandOf(type: ts.Type): ts.Symbol | undefined {
  return propertyOf(type, (p) => isBrand(p) && !isOptional(p));
}

/**
 * Does `type`, as the bound of a type parameter, keep refined types out? An
 * optional brand of type `never` does, as `Freezable` has.
 */
export function excludesRefined(type: ts.Type): boolean {
  return propertyOf(type, (p) => isBrand(p) && isOptional(p)) !== undefined;
}

/**
 * Is every value of `type` frozen: is it a `Frozen`, which only functions that
 * freeze their value make? Such a type has a property that no value has, as a
 * refined type does, declared by `@typesugar/type-system` itself.
 */
export function isFrozenType(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every(isFrozenType);
  return propertyOf(type, isFrozenMark) !== undefined;
}
