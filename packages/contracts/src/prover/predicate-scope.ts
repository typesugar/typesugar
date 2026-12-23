/**
 * What the names in a `@refinement` predicate mean (BUILD-TIME ONLY).
 *
 * A predicate is written in the refined type's file and used as a fact in
 * another. The prover compares names as text, so a name both files can spell
 * must mean the same thing in both. Only three kinds do: the value (`$`), a
 * type parameter (`${N}`, replaced by a literal), and a standard global that
 * neither file shadows. Any other name (`$ <= MAX`, `isValid($)`) is reported
 * at the declaration and gives no facts: the caller may have its own `MAX`.
 *
 * The list below says which globals are standard; the checker decides that
 * the name still denotes the global where it is written and where it is used.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

/** ECMAScript globals (and `URL`) a predicate may name. */
export const STANDARD_GLOBALS: ReadonlySet<string> = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Intl",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "RegExp",
  "Set",
  "String",
  "URL",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
]);

/** Names a node's binding introduces (`x`, `{ a, b: [c] }`). */
function bindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) bindingNames(element.name, out);
  }
}

/**
 * Every name declared anywhere inside `scope` (parameters, variables,
 * function and class names, catch bindings). Treated as bound in the whole
 * of `scope`: over-approximating a binding only means a `$` is left
 * unsubstituted, which can only lose a fact, never invent one.
 */
export function namesDeclaredIn(scope: ts.Node): Set<string> {
  const out = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
      bindingNames(node.name, out);
    } else if (
      (ts.isFunctionExpression(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isClassDeclaration(node)) &&
      node.name
    ) {
      out.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return out;
}

/** Is identifier `node` a reference (not a property name, label or the like)? */
export function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isMetaProperty(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if (
    (ts.isLabeledStatement(parent) ||
      ts.isBreakStatement(parent) ||
      ts.isContinueStatement(parent)) &&
    parent.label === node
  ) {
    return false;
  }
  return true;
}

/** Is `node` a scope whose own declarations bind names for everything inside it? */
export function bindsNames(node: ts.Node): boolean {
  return (
    ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isBlock(node) || ts.isCatchClause(node)
  );
}

/**
 * Visit every value reference in `root` that no binding inside `root`
 * captures. `this`, `super` and `import.meta` are visited too: they depend on
 * where the expression is evaluated just as a free name does.
 */
export function forEachFreeReference(root: ts.Node, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node, bound: ReadonlySet<string>): void => {
    if (ts.isTypeNode(node)) return;
    if (
      node.kind === ts.SyntaxKind.ThisKeyword ||
      node.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isMetaProperty(node)
    ) {
      visit(node);
      return;
    }
    if (ts.isIdentifier(node)) {
      if (!bound.has(node.text) && isReference(node)) visit(node);
      return;
    }
    const inner = bindsNames(node) ? new Set([...bound, ...namesDeclaredIn(node)]) : bound;
    ts.forEachChild(node, (child) => walk(child, inner));
  };
  walk(root, new Set());
}

/**
 * Does `name` denote the global of that name at `location`: does nothing in
 * scope there (a parameter, a local, an import, a module-level declaration)
 * shadow it? Resolved through the checker. A synthesized location has no
 * scope to ask about, so the answer is no.
 */
export function denotesGlobal(checker: ts.TypeChecker, name: string, location: ts.Node): boolean {
  if (isSyntheticNode(location)) return false;
  try {
    return checker.resolveName(name, location, ts.SymbolFlags.Value, true) === undefined;
  } catch {
    return false;
  }
}

/**
 * The properties of the value `root` reads, when every free `$` reads one
 * property of it (`$.length`) and nothing deeper (`$.items.length`,
 * `$.every(...)`, `f($)`); otherwise undefined. Freezing an object fixes its
 * own properties, not what they refer to, so only such a predicate can keep
 * holding for a frozen value.
 */
export function ownPropertiesRead(root: ts.Expression): ReadonlySet<string> | undefined {
  const names = new Set<string>();
  let ok = true;
  forEachFreeReference(root, (node) => {
    if (!ts.isIdentifier(node) || node.text !== "$") return;
    const read = node.parent;
    if (!read || !ts.isPropertyAccessExpression(read) || read.expression !== node) {
      ok = false;
      return;
    }
    names.add(read.name.text);
    const user = read.parent;
    if (
      user &&
      (ts.isPropertyAccessExpression(user) ||
        ts.isElementAccessExpression(user) ||
        ts.isCallExpression(user))
    ) {
      ok = false;
    }
    names.add(read.name.text);
  });
  return ok ? names : undefined;
}
