/**
 * The types of a function that takes the place of a call.
 *
 * An instance's method can return one: `adder: (a) => (x) => x + a`. There the typeclass gives `x`
 * its type. In `const add3 = S.adder(3)`, inlined to `(x) => x + 3`, nothing does, and checking the
 * expanded code reported TS7006, "Parameter 'x' implicitly has an 'any' type". The function gets
 * the types that the call has.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { typeToPortableTypeNode } from "@typesugar/core";

const isThis = (p: ts.ParameterDeclaration): boolean =>
  ts.isIdentifier(p.name) && p.name.text === "this";

const isUntyped = (p: ts.ParameterDeclaration): boolean => !p.type && !p.initializer && !isThis(p);

/**
 * `made`, the code for `call`, with a type on each parameter that would have none there. Undefined
 * where one can't be written: the call has to stay. `isNameable` asks whether a type can be used there.
 */
export function withParameterTypes(
  ctx: MacroContext,
  made: ts.Expression,
  call: ts.Expression,
  isNameable: (type: ts.TypeNode) => boolean
): ts.Expression | undefined {
  if (!hasUntyped(made) || /\.[cm]?jsx?$/.test(ctx.sourceFile.fileName)) return made;
  const { typeChecker: checker, program, sourceFile } = ctx;
  const { factory } = ts;
  let isWhole = true;

  const typed = (e: ts.Expression, type: ts.Type | undefined): ts.Expression => {
    if (!hasUntyped(e)) return e;
    if (ts.isParenthesizedExpression(e)) {
      return factory.updateParenthesizedExpression(e, typed(e.expression, type));
    }
    if (ts.isConditionalExpression(e)) {
      const { condition, questionToken, colonToken } = e;
      const [whenTrue, whenFalse] = [typed(e.whenTrue, type), typed(e.whenFalse, type)];
      return factory.updateConditionalExpression(
        e,
        condition,
        questionToken,
        whenTrue,
        colonToken,
        whenFalse
      );
    }
    if (ts.isObjectLiteralExpression(e)) {
      const properties = e.properties.map((p) => {
        if (ts.isMethodDeclaration(p) && p.parameters.some(isUntyped)) isWhole = false;
        if (!ts.isPropertyAssignment(p) || !hasUntyped(p.initializer)) return p;
        const name = ts.isComputedPropertyName(p.name) ? undefined : p.name.text;
        const member = name === undefined ? undefined : type?.getProperty(name);
        const value = member && checker.getTypeOfSymbolAtLocation(member, call);
        return factory.updatePropertyAssignment(p, p.name, typed(p.initializer, value));
      });
      return factory.updateObjectLiteralExpression(e, properties);
    }
    if (ts.isCallExpression(e)) {
      const fn = appliedFunction(e)!;
      const f = withBody(fn, (body) => typedBody(body, type));
      const callee = factory.updateParenthesizedExpression(
        e.expression as ts.ParenthesizedExpression,
        f
      );
      return factory.updateCallExpression(e, callee, e.typeArguments, e.arguments);
    }
    const signatures = type ? checker.getNonNullableType(type).getCallSignatures() : [];
    const signature = signatures.length === 1 ? signatures[0] : undefined;
    const fn = e as FunctionValue;
    if (!signature || signature.typeParameters?.length) {
      isWhole = false;
      return e;
    }
    const takes = signature.getParameters();
    const parameters = fn.parameters.map((p, i) => {
      if (!isUntyped(p)) return p;
      const declared = takes[i]?.valueDeclaration;
      const isRest = !!declared && ts.isParameter(declared) && !!declared.dotDotDotToken;
      const node =
        takes[i] && isRest === !!p.dotDotDotToken
          ? typeToPortableTypeNode(
              program,
              checker,
              sourceFile,
              checker.getTypeOfSymbolAtLocation(takes[i], call),
              call
            )
          : undefined;
      if (!node || !isNameable(node)) {
        isWhole = false;
        return p;
      }
      return factory.updateParameterDeclaration(
        p,
        p.modifiers,
        p.dotDotDotToken,
        p.name,
        p.questionToken,
        node,
        undefined
      );
    });
    return withBody(
      fn,
      (body) => (fn.type ? body : typedBody(body, signature.getReturnType())),
      parameters
    );
  };
  const typedBody = (body: ts.ConciseBody, type: ts.Type | undefined): ts.ConciseBody => {
    if (!ts.isBlock(body)) return typed(body, type);
    const visit = (n: ts.Node): ts.Node => {
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) return n;
      if (!ts.isReturnStatement(n) || !n.expression) return ts.visitEachChild(n, visit, undefined);
      return factory.updateReturnStatement(n, typed(n.expression, type));
    };
    return visit(body) as ts.Block;
  };
  const result = typed(made, checker.getTypeAtLocation(call));
  if (isWhole) return result;
  // What is around the call may give them one: `xs.map(S.adder(3))`.
  return checker.getContextualType(call) ? made : undefined;
}

/** Is there a function without the types of its parameters where only the call's type gives them? */
function hasUntyped(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return hasUntyped(e.expression);
  if (ts.isConditionalExpression(e)) return hasUntyped(e.whenTrue) || hasUntyped(e.whenFalse);
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.some((p) =>
      ts.isMethodDeclaration(p)
        ? p.parameters.some(isUntyped)
        : ts.isPropertyAssignment(p) && hasUntyped(p.initializer)
    );
  }
  const applied = appliedFunction(e);
  if (applied) return !applied.type && returnsUntyped(applied.body);
  if (!ts.isArrowFunction(e) && !ts.isFunctionExpression(e)) return false;
  return e.parameters.some(isUntyped) || (!e.type && returnsUntyped(e.body));
}

function returnsUntyped(body: ts.ConciseBody): boolean {
  if (!ts.isBlock(body)) return hasUntyped(body);
  const visit = (n: ts.Node): boolean => {
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return false;
    if (ts.isReturnStatement(n)) return !!n.expression && hasUntyped(n.expression);
    return ts.forEachChild(n, visit) ?? false;
  };
  return visit(body);
}

type FunctionValue = ts.ArrowFunction | ts.FunctionExpression;

/** `f` in `(f)(a)`, a body applied in place: its parameters have the types of the arguments. */
function appliedFunction(e: ts.Expression): FunctionValue | undefined {
  if (!ts.isCallExpression(e) || !ts.isParenthesizedExpression(e.expression)) return undefined;
  const { expression } = e.expression;
  const isPlain =
    (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) &&
    !expression.modifiers?.length &&
    !expression.asteriskToken;
  return isPlain ? expression : undefined;
}

function withBody(
  fn: FunctionValue,
  change: (body: ts.ConciseBody) => ts.ConciseBody,
  parameters: readonly ts.ParameterDeclaration[] = fn.parameters
): FunctionValue {
  const { modifiers, typeParameters, type } = fn;
  const body = change(fn.body);
  return ts.isArrowFunction(fn)
    ? ts.factory.updateArrowFunction(
        fn,
        modifiers,
        typeParameters,
        parameters,
        type,
        fn.equalsGreaterThanToken,
        body
      )
    : ts.factory.updateFunctionExpression(
        fn,
        modifiers,
        fn.asteriskToken,
        fn.name,
        typeParameters,
        parameters,
        type,
        body as ts.Block
      );
}
