/**
 * Can a parameter receive a value its own type does not allow (BUILD-TIME ONLY)?
 *
 * TypeScript compares method parameters both ways round, so a method may take
 * a refined type where the member it overrides or implements takes any number:
 *
 * ```typescript
 * class Square extends Shape { override scale(by: Positive) { ... } }
 * const shape: Shape = new Square();
 * shape.scale(-5); // no cast, no error
 * ```
 *
 * Such a parameter gives no facts. Every declared way to reach the method is
 * checked: the classes and interfaces its class extends or implements, their
 * index signatures, its own overloads, and each type an object literal is
 * written for. Assigning the
 * object to an unrelated interface later is not seen (the contracts guide
 * lists it as a trusted route). Types are compared through the checker.
 */

import * as ts from "typescript";

type HasHeritage = ts.ClassLikeDeclaration | ts.InterfaceDeclaration;

/**
 * Does the program check function parameters one way round only? Without
 * `strictFunctionTypes`, `(x: Positive) => void` passes as `(x: number) => void`.
 */
export function checksFunctionParameters(options: ts.CompilerOptions): boolean {
  // `strict` is on by default from TypeScript 6.
  const strictByDefault = Number(ts.version.split(".")[0]) >= 6;
  return options.strictFunctionTypes ?? options.strict ?? strictByDefault;
}

/** May `parameter` be passed a value that its declared type excludes, with no cast? */
export function mayReceiveWiderValue(
  checker: ts.TypeChecker,
  parameter: ts.ParameterDeclaration
): boolean {
  const fn = parameter.parent;
  if (!ts.isFunctionLike(fn) || !fn.name) return false;
  const symbol = symbolOf(checker, fn);
  if (!symbol) return ts.isMethodDeclaration(fn);

  const named = fn.parameters.filter((p) => !isThisParameter(p));
  const index = named.indexOf(parameter);
  const isWider = (signature: ts.Signature | undefined): boolean =>
    signature === undefined || acceptsWider(checker, signature, index, parameter);

  for (const declaration of symbol.declarations ?? []) {
    if (declaration === fn || !ts.isFunctionLike(declaration)) continue;
    if (isWider(checker.getSignatureFromDeclaration(declaration))) return true;
  }
  if (!ts.isMethodDeclaration(fn)) return false;

  /** May a call through something of `type` pass a wider value? */
  const callsWider = (type: ts.Type): boolean =>
    membersOf(checker.getNonNullableType(type)).some((member) => {
      const signatures = member.getCallSignatures();
      return signatures.length === 0 || signatures.some(isWider);
    });
  /** Through a key the checker doesn't know: `o[k](-5)`. What can't be called says nothing. */
  const indexCallsWider = (type: ts.Type): boolean =>
    checker
      .getIndexInfosOfType(type)
      .flatMap((info) => membersOf(info.type))
      .some(
        (member) =>
          (member.flags & ts.TypeFlags.Any) !== 0 || member.getCallSignatures().some(isWider)
      );
  /** The member that the method stands for in `type`. By symbol, since a name may be one. */
  const memberIn = (type: ts.Type): ts.Symbol | undefined =>
    checker.getPropertiesOfType(type).find((p) => p.escapedName === symbol.escapedName);

  const owner = fn.parent;
  if (ts.isObjectLiteralExpression(owner)) {
    const contextual = checker.getContextualType(owner);
    if (!contextual) return false;
    // Each type the literal may be used as must say what the method takes. One
    // that doesn't have the method, or that was itself inferred from this
    // literal (`register<T extends Sink>({ ... })`), leaves that unknown.
    return membersOf(checker.getNonNullableType(contextual)).some((type) => {
      if (indexCallsWider(type)) return true;
      const member = memberIn(type);
      if (!member) return checker.getIndexInfosOfType(type).length === 0;
      return (
        member.declarations?.includes(fn) === true ||
        callsWider(checker.getTypeOfSymbolAtLocation(member, fn))
      );
    });
  }
  if (!ts.isClassLike(owner)) return true;
  const isStatic = (ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Static) !== 0;
  const { symbol: ownerSymbol } = checker.getTypeAtLocation(owner);
  if (!ownerSymbol) return true;
  const own = isStatic
    ? checker.getTypeOfSymbolAtLocation(ownerSymbol, owner)
    : checker.getDeclaredTypeOfSymbol(ownerSymbol);
  if (indexCallsWider(own)) return true;
  const declarations = ownerSymbol.declarations ?? [];
  for (const base of declaredBases(checker, declarations, isStatic)) {
    if (base.flags & ts.TypeFlags.Any || indexCallsWider(base)) return true;
    const member = memberIn(base);
    if (member && callsWider(checker.getTypeOfSymbolAtLocation(member, fn))) return true;
  }
  return false;
}

/** The member `fn` declares. A computed name (`[key]() {}`) has none of its own to ask for. */
function symbolOf(
  checker: ts.TypeChecker,
  fn: ts.SignatureDeclaration & { name?: ts.PropertyName | ts.Identifier }
): ts.Symbol | undefined {
  if (!fn.name) return undefined;
  if (!ts.isComputedPropertyName(fn.name)) return checker.getSymbolAtLocation(fn.name);
  const owner = fn.parent;
  if (!ts.isClassLike(owner) && !ts.isObjectLiteralExpression(owner)) return undefined;
  const type = checker.getTypeAtLocation(owner);
  const sides = ts.isClassLike(owner)
    ? [
        checker.getDeclaredTypeOfSymbol(type.symbol),
        checker.getTypeOfSymbolAtLocation(type.symbol, owner),
      ]
    : [type];
  return sides
    .flatMap((side) => checker.getPropertiesOfType(side))
    .find((p) => p.declarations?.includes(fn));
}

const membersOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

function isThisParameter(parameter: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(parameter.name) && parameter.name.text === "this";
}

/**
 * The types that a class with these declarations (an interface may be merged
 * with it) extends or implements, transitively.
 */
function* declaredBases(
  checker: ts.TypeChecker,
  declarations: readonly ts.Declaration[],
  isStatic: boolean
): Generator<ts.Type, void> {
  const hasHeritage = (d: ts.Declaration): d is HasHeritage =>
    ts.isClassLike(d) || ts.isInterfaceDeclaration(d);
  const seen = new Set<ts.Node>();
  const queue: HasHeritage[] = declarations.filter(hasHeritage);
  while (queue.length > 0) {
    const declaration = queue.shift()!;
    if (seen.has(declaration)) continue;
    seen.add(declaration);
    for (const clause of declaration.heritageClauses ?? []) {
      // Only a class's `extends` says anything about its static side.
      if (
        isStatic &&
        (clause.token === ts.SyntaxKind.ImplementsKeyword || !ts.isClassLike(declaration))
      ) {
        continue;
      }
      for (const node of clause.types) {
        const type = checker.getTypeAtLocation(node);
        yield isStatic ? checker.getTypeAtLocation(node.expression) : type;
        const parts = type.isIntersection() ? type.types : [type];
        for (const { symbol } of parts)
          queue.push(...(symbol?.declarations ?? []).filter(hasHeritage));
      }
    }
  }
}

/** Does `signature` take, at `index`, values that `parameter` does not? */
function acceptsWider(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  index: number,
  parameter: ts.ParameterDeclaration
): boolean {
  const parameters = signature.getParameters();
  const last = parameters[parameters.length - 1];
  const lastDeclaration = last?.valueDeclaration;
  const hasRest =
    lastDeclaration !== undefined &&
    ts.isParameter(lastDeclaration) &&
    lastDeclaration.dotDotDotToken !== undefined;
  let accepted: ts.Type | undefined;
  if (hasRest && index >= parameters.length - 1) {
    const rest = checker.getTypeOfSymbolAtLocation(last, parameter);
    accepted = checker.getIndexTypeOfType(rest, ts.IndexKind.Number);
  } else if (index < parameters.length) {
    accepted = checker.getTypeOfSymbolAtLocation(parameters[index], parameter);
  } else {
    return false; // callers through this signature pass nothing here
  }
  if (!accepted || accepted.flags & ts.TypeFlags.Any) return true;
  const own = checker.getTypeAtLocation(parameter);
  return !checker.isTypeAssignableTo(accepted, own);
}
