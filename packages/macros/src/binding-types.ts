/**
 * The types of expressions that use the bindings of a `seq:` block. Nothing
 * declares those until the block is expanded, so the checker gives them, and
 * what is read from them, the type `any`.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import { namesBoundAround } from "./diagnostic-suppression-rules.js";
import { isTypeReference, matchTypeParameters, mentions } from "./type-arguments.js";

/** Reports `type` for a place of `parameter`: undefined when it isn't known. */
type Report = (parameter: ts.Type, type: ts.Type | null | undefined, taken: boolean) => void;

/** Reads the types of one call's arguments. */
export class BindingTypes {
  /** The types of names, by what they are declared or bound with. Undefined while one is read. */
  private readonly names = new Map<ts.Node, ts.Type | undefined>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /** {@link matchTypeParameters} of the type `declared` for a parameter, and the argument `value`. */
  match(declared: ts.Type, value: ts.Expression, report: Report): void {
    const { checker } = this;
    const literal = ts.isParenthesizedExpression(value) ? value.expression : value;
    const there = checker.getNonNullableType(declared);
    if (
      !isSyntheticNode(literal) &&
      ts.isObjectLiteralExpression(literal) &&
      !literal.properties.some(ts.isSpreadAssignment)
    ) {
      const values = literal.properties.map((p) =>
        ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) && p.name
      );
      const names = literal.properties.map((p) => p.name && checker.getSymbolAtLocation(p.name));
      for (const property of there.getProperties()) {
        const type = checker.getTypeOfSymbol(property);
        const given = values[names.findIndex((n) => n?.name === property.name)];
        if (given) this.match(type, given, report);
        else matchTypeParameters(checker, type, undefined, report);
      }
      if (there.getProperties().length > 0) return;
    }
    const element = checker.isArrayType(there) && there.getNumberIndexType();
    if (element && !isSyntheticNode(literal) && ts.isArrayLiteralExpression(literal)) {
      for (const e of literal.elements) {
        if (ts.isSpreadElement(e)) this.match(declared, e.expression, report);
        else this.match(element, e, report);
      }
      return;
    }
    matchTypeParameters(checker, declared, this.typeOf(value), report);
  }

  /** The type of `e`, or undefined when it can't be told, or is `any`. */
  private typeOf(e: ts.Expression): ts.Type | undefined {
    const { checker } = this;
    if (isSyntheticNode(e)) return undefined;
    if (ts.isParenthesizedExpression(e)) return this.typeOf(e.expression);
    if (ts.isNonNullExpression(e)) {
      const type = this.typeOf(e.expression);
      return type && checker.getNonNullableType(type);
    }
    const type = checker.getTypeAtLocation(e);
    if (!mentions(checker, type, ts.TypeFlags.Any)) return type;
    if (ts.isIdentifier(e)) return this.typeOfName(e);
    if (ts.isAwaitExpression(e)) {
      const promised = this.typeOf(e.expression);
      return promised && checker.getAwaitedType(promised);
    }
    if (ts.isPropertyAccessExpression(e))
      return e.questionDotToken ? undefined : this.typeOfMember(e);
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const method = this.typeOfMember(e.expression);
      return this.fromSignatures(method, (signature) => signature.getReturnType());
    }
    return undefined;
  }

  private typeOfMember({ expression, name }: ts.PropertyAccessExpression): ts.Type | undefined {
    return this.memberOf(this.typeOf(expression), name.text);
  }

  private memberOf(on: ts.Type | undefined, name: string): ts.Type | undefined {
    const member = on && this.checker.getPropertyOfType(on, name);
    return member && this.checker.getTypeOfSymbol(member);
  }

  /** What `read` gives for each signature of a method, if that is one type and the call has no part in it. */
  private fromSignatures(
    method: ts.Type | undefined,
    read: (signature: ts.Signature) => ts.Type | undefined
  ): ts.Type | undefined {
    const signatures = method?.getCallSignatures() ?? [];
    const [type, ...others] = signatures.map((signature) => {
      const own = signature.getTypeParameters() ?? [];
      const type = read(signature);
      let fixed = true;
      if (type) {
        matchTypeParameters(this.checker, type, undefined, (p) => (fixed &&= !own.includes(p)));
      }
      return fixed ? type : undefined;
    });
    return others.every((t) => t === type) ? type : undefined;
  }

  private typeOfName(name: ts.Identifier): ts.Type | undefined {
    const symbol = this.checker.getSymbolAtLocation(name);
    const from = symbol ? symbol.valueDeclaration : bindingOf(name);
    if (!from || isSyntheticNode(from) || this.names.has(from)) return from && this.names.get(from);
    this.names.set(from, undefined);
    const type = ts.isBinaryExpression(from)
      ? this.typeOfBinding(from)
      : ts.isVariableDeclaration(from) && !from.type && from.initializer && isConst(from)
        ? this.typeOf(from.initializer)
        : ts.isParameter(from) && !from.type && !from.initializer && !from.dotDotDotToken
          ? this.typeOfCallbackParameter(from)
          : undefined;
    this.names.set(from, type);
    return type;
  }

  /** `b` in `b << value`, one of what `value` holds, and in `b = value`. */
  private typeOfBinding(binding: ts.BinaryExpression): ts.Type | undefined {
    const type = this.typeOf(binding.right);
    if (!type || binding.operatorToken.kind === ts.SyntaxKind.EqualsToken) return type;
    if (hasFallback(binding)) return undefined;
    // Which of two type arguments a value holds (`Result<A, E>`, `Either<E, A>`) isn't known here.
    const args = isTypeReference(type)
      ? this.checker.getTypeArguments(type)
      : isOwnAlias(type.aliasSymbol)
        ? type.aliasTypeArguments
        : undefined;
    return type.getNumberIndexType() ?? (args?.length === 1 ? args[0] : undefined);
  }

  /** `x` in `b.map((x) => f(x))`. */
  private typeOfCallbackParameter(parameter: ts.ParameterDeclaration): ts.Type | undefined {
    const fn = parameter.parent;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) {
      return undefined;
    }
    const at = call.arguments.findIndex((arg) => arg === fn);
    const method = this.typeOfMember(call.expression);
    return this.passedToCallback(method, at, fn.parameters.indexOf(parameter));
  }

  /** What `method` passes as argument `index` to the callback that it takes as argument `at`. */
  private passedToCallback(method: ts.Type | undefined, at: number, index: number) {
    const { checker } = this;
    return this.fromSignatures(method, (signature) => {
      const callback = signature.getParameters()[at];
      const [taken] = callback
        ? checker.getNonNullableType(checker.getTypeOfSymbol(callback)).getCallSignatures()
        : [];
      const own = taken?.getParameters()[index];
      return own && checker.getTypeOfSymbol(own);
    });
  }

  /**
   * What `value.map(…)` passes to its callback: the `A` of a `Box<A>`, by the
   * method's own declaration. Undefined when that can't be told: for a
   * variable that holds a comprehension, or a value made from a bound name
   * whose type isn't known, or that hides an outer variable.
   */
  mappedFrom(value: ts.Expression, program: ts.Program): ts.Type | undefined {
    if (isSyntheticNode(value)) return undefined;
    const bound = namesBoundAround(value, program);
    if (bound.some(({ hides }) => hides)) return undefined;
    const type = bound.length > 0 ? this.typeOf(value) : this.checker.getTypeAtLocation(value);
    return this.passedToCallback(this.memberOf(type, "map"), 0, 0);
  }
}

function isConst({ parent }: ts.VariableDeclaration): boolean {
  return (parent.flags & ts.NodeFlags.Const) !== 0;
}

/** Is `binding` the left of `b << value ?? other`, whose `other` may hold another type? */
function hasFallback(binding: ts.BinaryExpression): boolean {
  const { BarBarToken, QuestionQuestionToken } = ts.SyntaxKind;
  let { parent } = binding;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === BarBarToken ||
      parent.operatorToken.kind === QuestionQuestionToken)
  );
}

/** Not for `type Many<A> = Option<A[]>`: a value of it holds an `A[]`, not an `A`. */
function isOwnAlias(alias: ts.Symbol | undefined): boolean {
  const declaration = alias?.declarations?.find(ts.isTypeAliasDeclaration);
  return declaration !== undefined && !ts.isTypeReferenceNode(declaration.type);
}

/**
 * What a `seq:` block binds the undeclared `name` with: `name << xs`, or
 * `name = x`. By its spelling, as the block's expansion binds it.
 */
function bindingOf(name: ts.Identifier): ts.BinaryExpression | undefined {
  const { LessThanLessThanToken, EqualsToken } = ts.SyntaxKind;
  let bound: ts.BinaryExpression | undefined;
  const search = (node: ts.Node): void => {
    if (node.pos >= name.pos || ts.isFunctionLike(node)) return;
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === LessThanLessThanToken ||
        node.operatorToken.kind === EqualsToken) &&
      ts.isIdentifier(node.left) &&
      node.left.text === name.text &&
      node.end <= name.pos
    ) {
      bound = node;
    }
    ts.forEachChild(node, search);
  };
  for (let scope: ts.Node = name; scope.parent && !bound; scope = scope.parent) {
    if (ts.isBlock(scope.parent) || ts.isSourceFile(scope.parent)) {
      scope.parent.statements.filter(ts.isLabeledStatement).forEach(search);
    }
  }
  return bound;
}
