/**
 * Does TypeScript refuse an assignment to an expression of the source?
 *
 * `o.b.value = 1` assigns `o.b` in the JavaScript, which the checked text
 * doesn't show, so whether `o.b` can be assigned is asked here. The checker has
 * no public answer: these are its own rules (`isAssignmentToReadonlyEntity`),
 * read from the symbol the expression resolves to.
 */

import * as ts from "typescript";

/** `x`, `a.b` or `a[b]`, without the casts around it. False for anything unresolved. */
export function isReadonlyTarget(checker: ts.TypeChecker, target: ts.Expression): boolean {
  if (ts.isIdentifier(target)) {
    const symbol = checker.getSymbolAtLocation(target);
    if (!symbol) return false;
    // An import, whatever it is of.
    return (symbol.flags & ts.SymbolFlags.Alias) !== 0 || isConstant(symbol);
  }
  if (ts.isPropertyAccessExpression(target)) {
    if (isModuleNamespace(checker, target.expression)) return true;
    const symbol = checker.getSymbolAtLocation(target);
    return symbol !== undefined && isReadonlyProperty(symbol, target);
  }
  if (ts.isElementAccessExpression(target)) {
    if (isModuleNamespace(checker, target.expression)) return true;
    const object = checker.getApparentType(checker.getTypeAtLocation(target.expression));
    const key = checker.getTypeAtLocation(target.argumentExpression);
    return (object.isUnion() ? object.types : [object]).some((o) =>
      (key.isUnion() ? key.types : [key]).some((k) => isReadonlyElement(checker, o, k, target))
    );
  }
  return false;
}

function isReadonlyElement(
  checker: ts.TypeChecker,
  object: ts.Type,
  key: ts.Type,
  target: ts.ElementAccessExpression
): boolean {
  if (key.isStringLiteral() || key.isNumberLiteral()) {
    const property = checker.getPropertyOfType(object, String(key.value));
    if (property) return isReadonlyProperty(property, target);
  } else if (key.flags & ts.TypeFlags.UniqueESSymbol) {
    const { escapedName } = key as ts.UniqueESSymbolType;
    const property = checker.getPropertiesOfType(object).find((p) => p.escapedName === escapedName);
    if (property) return isReadonlyProperty(property, target);
  }
  const infos = checker.getIndexInfosOfType(object);
  const applies = (i: ts.IndexInfo): boolean =>
    checker.isTypeAssignableTo(key, i.keyType) ||
    // A number is a key of a string index signature too.
    (i.keyType === checker.getStringType() && (key.flags & ts.TypeFlags.NumberLike) !== 0);
  const info =
    infos.find((i) => i.keyType === checker.getNumberType() && applies(i)) ?? infos.find(applies);
  return info?.isReadonly === true;
}

function isReadonlyProperty(
  symbol: ts.Symbol,
  target: ts.PropertyAccessExpression | ts.ElementAccessExpression
): boolean {
  if (isConstant(symbol) || symbol.flags & ts.SymbolFlags.EnumMember) return true;
  // A getter with no setter.
  if (symbol.flags & ts.SymbolFlags.Accessor && !(symbol.flags & ts.SymbolFlags.SetAccessor)) {
    return true;
  }
  if (!hasReadonlyModifier(symbol)) return false;
  // `this.x = …` in the constructor of the class that declares `x`.
  if (target.expression.kind !== ts.SyntaxKind.ThisKeyword) return true;
  const container = ts.findAncestor(target, ts.isFunctionLike);
  const declaredIn = symbol.valueDeclaration?.parent;
  return !(
    container &&
    ts.isConstructorDeclaration(container) &&
    // The class, or the constructor for a parameter property.
    (declaredIn === container.parent || declaredIn === container)
  );
}

/**
 * `readonly`, as declared or as a mapped type, a tuple or `as const` gives it:
 * there it is only on the checker's symbol (`getCheckFlags` is internal;
 * without it such a write isn't reported).
 */
function hasReadonlyModifier(symbol: ts.Symbol): boolean {
  const { getCheckFlags } = ts as unknown as { getCheckFlags?: (symbol: ts.Symbol) => number };
  const CHECK_FLAGS_READONLY = 1 << 3;
  if (getCheckFlags && getCheckFlags(symbol) & CHECK_FLAGS_READONLY) return true;
  return (
    symbol.valueDeclaration !== undefined &&
    (ts.getCombinedModifierFlags(symbol.valueDeclaration) & ts.ModifierFlags.Readonly) !== 0
  );
}

/** A `const`, or a name that is no variable at all. */
function isConstant(symbol: ts.Symbol): boolean {
  const { valueDeclaration, flags } = symbol;
  if (flags & ts.SymbolFlags.Variable) {
    return (
      valueDeclaration !== undefined &&
      (ts.getCombinedNodeFlags(valueDeclaration) & ts.NodeFlags.Constant) !== 0
    );
  }
  return (flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Function | ts.SymbolFlags.Enum)) !== 0;
}

/** `ns` of `import * as ns`: none of its exports can be assigned through it. */
function isModuleNamespace(checker: ts.TypeChecker, e: ts.Expression): boolean {
  return (
    ts.isIdentifier(e) &&
    (checker.getSymbolAtLocation(e)?.declarations ?? []).some(ts.isNamespaceImport)
  );
}

/**
 * Is `target` an export read through a namespace object that TypeScript lets
 * one assign to: `export * as ns`, `await import("m")`, a `const` that holds
 * one? The assignment throws, and no error says so. By the symbol of the
 * object's type, which is the module's own; a `namespace X {}` of TypeScript's
 * is an ordinary object.
 */
export function isUncheckedModuleExport(checker: ts.TypeChecker, target: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return false;
  if (isModuleNamespace(checker, target.expression)) return false;
  const type = checker.getTypeAtLocation(target.expression);
  return (type.isIntersection() ? type.types : [type]).some((t) =>
    t
      .getSymbol()
      ?.declarations?.some(
        (d) => ts.isSourceFile(d) || (ts.isModuleDeclaration(d) && ts.isStringLiteral(d.name))
      )
  );
}
