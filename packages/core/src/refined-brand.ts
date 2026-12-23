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

function isBrand(property: ts.Symbol): boolean {
  if (!property.name.includes("__refined__")) return false;
  return (property.declarations ?? []).some((declaration) => {
    if (!ts.isPropertySignature(declaration) && !ts.isPropertyDeclaration(declaration)) {
      return false;
    }
    const name = ts.isComputedPropertyName(declaration.name)
      ? declaration.name.expression
      : declaration.name;
    return ts.isIdentifier(name) && name.text === "__refined__";
  });
}

/** The brand property of `type`, if it is a refined type. Not of a union: ask of each member. */
export function refinedBrandOf(type: ts.Type): ts.Symbol | undefined {
  if (type.isUnion()) return undefined;
  const parts = type.isIntersection() ? type.types : [type];
  for (const part of parts) {
    if (!(part.flags & ts.TypeFlags.Object)) continue;
    const brand = part.getProperties().find(isBrand);
    if (brand) return brand;
  }
  return undefined;
}
