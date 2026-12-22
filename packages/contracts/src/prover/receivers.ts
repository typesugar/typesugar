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
 * checked: the classes and interfaces its class extends or implements, its own
 * overloads, and the type an object literal is written for. Assigning the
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
  const symbol = checker.getSymbolAtLocation(fn.name);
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
  for (const base of declaredBases(checker, fn)) {
    if (base.flags & ts.TypeFlags.Any) return true;
    const member = checker.getPropertyOfType(base, symbol.name);
    if (!member) continue;
    const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(member, fn));
    const signatures = type.getCallSignatures();
    if (signatures.length === 0 || signatures.some(isWider)) return true;
  }
  return false;
}

function isThisParameter(parameter: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(parameter.name) && parameter.name.text === "this";
}

/** The types whose members `method` overrides, implements or is checked against, transitively. */
function* declaredBases(
  checker: ts.TypeChecker,
  method: ts.MethodDeclaration
): Generator<ts.Type, void> {
  const owner = method.parent;
  if (ts.isObjectLiteralExpression(owner)) {
    const contextual = checker.getContextualType(owner);
    if (contextual && !(contextual.flags & ts.TypeFlags.Any)) yield contextual;
    return;
  }
  const isStatic = (ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static) !== 0;
  const seen = new Set<ts.Node>();
  const queue: HasHeritage[] = [owner];
  while (queue.length > 0) {
    const declaration = queue.shift()!;
    if (seen.has(declaration)) continue;
    seen.add(declaration);
    for (const clause of declaration.heritageClauses ?? []) {
      // Only `extends` says anything about a class's static side.
      if (isStatic && clause.token === ts.SyntaxKind.ImplementsKeyword) continue;
      for (const node of clause.types) {
        const type = checker.getTypeAtLocation(node);
        yield isStatic ? checker.getTypeAtLocation(node.expression) : type;
        const parts = type.isIntersection() ? type.types : [type];
        for (const { symbol } of parts) {
          for (const d of symbol?.declarations ?? []) {
            if (ts.isClassLike(d) || ts.isInterfaceDeclaration(d)) queue.push(d);
          }
        }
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
  const isAllowed = (type: ts.Type): boolean =>
    checker.isTypeAssignableTo(type, own) ||
    // `undefined` becomes the parameter's default.
    (parameter.initializer !== undefined && (type.flags & ts.TypeFlags.Undefined) !== 0);
  return !(accepted.isUnion() ? accepted.types.every(isAllowed) : isAllowed(accepted));
}
