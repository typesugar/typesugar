/**
 * Which arguments can have another value later (BUILD-TIME ONLY).
 *
 * Substituting an argument for a parameter reads it where the body uses it,
 * not at the call. That is the same value unless something has written to it
 * in between, which nothing can for a constant.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  forEachDescendant,
  isSyntheticNode,
  type MacroContext,
} from "@typesugar/core";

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

/** A variable that something in its file changes after its declaration. */
interface Change {
  name: ts.Identifier;
  /** Given another value; otherwise a part of its value is. */
  assigned: boolean;
}

/** Per file, by the text of the variable's name. */
const changesByFile = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly Change[]>>();

function changesIn(ctx: MacroContext, file: ts.SourceFile): ReadonlyMap<string, readonly Change[]> {
  const known = changesByFile.get(file);
  if (known) return known;
  const changes = new Map<string, Change[]>();
  const add = (target: ts.Expression, assigned: boolean): void => {
    const name = variableOf(target);
    if (!name) return;
    const others = changes.get(name.text);
    if (others) others.push({ name, assigned });
    else changes.set(name.text, [{ name, assigned }]);
  };
  forEachDescendant(file, (n) => {
    for (const target of assignmentTargets(n)) add(target, ts.isIdentifier(target));
    if (ts.isDeleteExpression(n)) add(n.expression, false);
    if (ts.isCallExpression(n) && n.arguments.length > 0 && isGlobalMethodCall(ctx, n)) {
      add(n.arguments[0], false);
    }
  });
  changesByFile.set(file, changes);
  return changes;
}

/** `x` in `x`, `x.a` and `(x[0] as T).b`. */
function variableOf(target: ts.Expression): ts.Identifier | undefined {
  while (
    ts.isPropertyAccessExpression(target) ||
    ts.isElementAccessExpression(target) ||
    ts.isParenthesizedExpression(target) ||
    ts.isAssertionExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isNonNullExpression(target)
  ) {
    target = target.expression;
  }
  return ts.isIdentifier(target) ? target : undefined;
}

/** `Object.assign(…)`, `Reflect.set(…)`: a method of one of the language's own variables. */
function isGlobalMethodCall(ctx: MacroContext, call: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  const receiver = call.expression.expression;
  if (!ts.isIdentifier(receiver)) return false;
  const declarations = symbolOf(ctx, receiver)?.declarations ?? [];
  return declarations.some((d) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()));
}

function changesOf(ctx: MacroContext, d: ts.Declaration): readonly Change[] {
  const name = ts.getNameOfDeclaration(d);
  if (!name || !ts.isIdentifier(name)) return [];
  const changes = changesIn(ctx, d.getSourceFile()).get(name.text) ?? [];
  return changes.filter((c) => symbolOf(ctx, c.name)?.declarations?.includes(d));
}

/** Does something in its file assign what `d` declares, after the declaration? */
function isAssigned(ctx: MacroContext, d: ts.Declaration): boolean {
  return changesOf(ctx, d).some((c) => c.assigned);
}

/**
 * Can the object that `d` declares be another one later, or have other
 * members? Yes for a `let`, and where its file writes a member of it or gives
 * it to a method such as `Object.assign`. A change through another variable
 * that holds the object is not seen, nor one in another file.
 */
export function objectCanChange(ctx: MacroContext, d: ts.VariableDeclaration): boolean {
  return (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) === 0 || changesOf(ctx, d).length > 0;
}
