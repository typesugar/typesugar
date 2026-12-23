/**
 * Which arguments can have another value later (BUILD-TIME ONLY).
 *
 * Substituting an argument for a parameter reads it where the body uses it,
 * not at the call. That is the same value unless something has written to it
 * in between, which nothing can for a constant.
 */

import * as ts from "typescript";
import { assignmentTargets, isSyntheticNode, type MacroContext } from "@typesugar/core";

const constantNames = new WeakSet<ts.Identifier>();

/** `name`, which the inliner made for a value that it binds once. */
export function constantName(name: ts.Identifier): ts.Identifier {
  constantNames.add(name);
  return name;
}

export function isConstantName(e: ts.Node): boolean {
  return ts.isIdentifier(e) && constantNames.has(e);
}

/**
 * Can the value of `e`, which has no effect itself, be different after
 * something else has run? Yes for a property, for a variable that isn't
 * `const`, and for a parameter or function that its file assigns. A generated
 * name says nothing about its variable, so that is yes too, unless it is a
 * {@link constantName}.
 */
export function canChange(ctx: MacroContext, e: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return true;
  if (!ts.isIdentifier(e)) {
    return ts.forEachChild(e, (part) => !ts.isTypeNode(part) && canChange(ctx, part)) ?? false;
  }
  if (isConstantName(e)) return false;
  // An argument that was copied says which name in the source it is.
  const name = ts.getOriginalNode(e);
  if (!ts.isIdentifier(name) || isSyntheticNode(name) || !name.getSourceFile()) return true;
  const symbol = symbolOf(ctx, name);
  const declarations = symbol?.declarations ?? [];
  // An import that isn't found has none either, and neither have these two.
  if (symbol && declarations.length === 0) {
    return !["undefined", "arguments"].includes(name.text);
  }
  return declarations.some((d) => {
    const root = ts.isBindingElement(d) ? ts.walkUpBindingElementsAndPatterns(d) : d;
    if (!ts.isVariableDeclaration(root)) return isAssigned(ctx, d);
    return (ts.getCombinedNodeFlags(root) & ts.NodeFlags.Const) === 0 && !isFixedGlobal(ctx, root);
  });
}

/** `NaN` and `Infinity` are declared with `var`. */
function isFixedGlobal(ctx: MacroContext, d: ts.VariableDeclaration): boolean {
  return (
    ts.isIdentifier(d.name) &&
    (d.name.text === "NaN" || d.name.text === "Infinity") &&
    ctx.program.isSourceFileDefaultLibrary(d.getSourceFile())
  );
}

function symbolOf(ctx: MacroContext, name: ts.Identifier): ts.Symbol | undefined {
  const { typeChecker } = ctx as Partial<MacroContext>;
  if (!typeChecker) return undefined;
  const symbol =
    name.parent && ts.isShorthandPropertyAssignment(name.parent)
      ? typeChecker.getShorthandAssignmentValueSymbol(name.parent)
      : typeChecker.getSymbolAtLocation(name);
  return symbol && symbol.flags & ts.SymbolFlags.Alias
    ? typeChecker.getAliasedSymbol(symbol)
    : symbol;
}

/** Per file: the names in it that something assigns after their declaration. */
const assignedNames = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly ts.Identifier[]>>();

function assignedIn(file: ts.SourceFile): ReadonlyMap<string, readonly ts.Identifier[]> {
  const known = assignedNames.get(file);
  if (known) return known;
  const names = new Map<string, ts.Identifier[]>();
  const visit = (n: ts.Node): void => {
    for (const target of assignmentTargets(n)) {
      if (ts.isIdentifier(target)) {
        const others = names.get(target.text);
        if (others) others.push(target);
        else names.set(target.text, [target]);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  assignedNames.set(file, names);
  return names;
}

/** Does something in its file assign what `d` declares, after the declaration? */
function isAssigned(ctx: MacroContext, d: ts.Declaration): boolean {
  const name = ts.getNameOfDeclaration(d);
  if (!name || !ts.isIdentifier(name)) return false;
  const assigned = assignedIn(d.getSourceFile()).get(name.text) ?? [];
  return assigned.some((a) => symbolOf(ctx, a)?.declarations?.includes(d));
}
