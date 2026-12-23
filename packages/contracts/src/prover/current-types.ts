/**
 * What an expression's value may be now, not when it was last tested
 * (BUILD-TIME ONLY).
 *
 * After `if (typeof o.n === "number")`, TypeScript takes `o.n` for a number
 * until this function assigns it, whatever else runs in between. So for a
 * property, an element, or a variable that a nested function assigns, only the
 * declared type is sure, and the type at a use of it is not.
 */

import * as ts from "typescript";
import { isPrimitive, unwrap } from "./values.js";
import { variableOf, type FunctionVariables } from "./variables.js";

export const membersOf = (type: ts.Type): readonly ts.Type[] =>
  type.isUnion() ? type.types : [type];

export class CurrentTypes {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly variables: FunctionVariables
  ) {}

  /** The types the value of `e` may have, one of which it does; `any` when that isn't known. */
  of(e: ts.Expression): readonly ts.Type[] {
    const { checker } = this;
    const node = unwrap(e);
    if (ts.isIdentifier(node)) {
      const variable = variableOf(checker, node);
      return [
        !variable?.declarations || this.variables.lasting(variable)
          ? checker.getTypeAtLocation(node)
          : checker.getTypeOfSymbol(variable),
      ];
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const found = ts.isPropertyAccessExpression(node)
        ? this.propertiesOf(node).map((p) => checker.getTypeOfSymbol(p))
        : this.elementsOf(node);
      return found.length > 0 ? found : [checker.getAnyType()];
    }
    if (ts.isConditionalExpression(node)) {
      return [...this.of(node.whenTrue), ...this.of(node.whenFalse)];
    }
    if (ts.isBinaryExpression(node)) {
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.CommaToken:
        case ts.SyntaxKind.EqualsToken:
          return this.of(node.right);
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.BarBarToken:
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
        case ts.SyntaxKind.BarBarEqualsToken:
        case ts.SyntaxKind.QuestionQuestionEqualsToken:
          return [...this.of(node.left), ...this.of(node.right)];
      }
    }
    return [checker.getTypeAtLocation(node)];
  }

  /** The one type that `e` is declared with, whatever a test on the way to it said. */
  declared(e: ts.Expression): ts.Type | undefined {
    const node = unwrap(e);
    const variable = ts.isIdentifier(node) && variableOf(this.checker, node);
    const types = variable ? [this.checker.getTypeOfSymbol(variable)] : this.of(node);
    return types.length === 1 ? types[0] : undefined;
  }

  /** What `e.name` may read: a property for each type of `e` that has one. */
  propertiesOf(node: ts.PropertyAccessExpression): readonly ts.Symbol[] {
    if (!ts.isIdentifier(node.name)) {
      const property = this.checker.getSymbolAtLocation(node.name); // `this.#n`
      return property ? [property] : [];
    }
    return this.propertiesNamed(this.objects(node.expression), node.name.text);
  }

  propertiesNamed(types: readonly ts.Type[], name: string): readonly ts.Symbol[] {
    return types.flatMap((type) => this.checker.getPropertyOfType(type, name) ?? []);
  }

  /** The types `e` may have when a property of it is read, one by one. */
  objects(e: ts.Expression): readonly ts.Type[] {
    return this.of(e).flatMap((type) => membersOf(this.checker.getNonNullableType(type)));
  }

  private elementsOf(node: ts.ElementAccessExpression): readonly ts.Type[] {
    const keys = this.of(node.argumentExpression);
    return this.objects(node.expression).flatMap((type) => {
      const [key] = keys;
      if (keys.length === 1 && (key.isStringLiteral() || key.isNumberLiteral())) {
        const property = this.checker.getPropertyOfType(type, String(key.value));
        if (property) return [this.checker.getTypeOfSymbol(property)];
      }
      return this.checker.getIndexInfosOfType(type).map((info) => info.type);
    });
  }

  /**
   * Is every value `e` may have a primitive, so that using it as an operand
   * runs no code? `typeof o.n === "number" && o.n > 5` says so as well, inside
   * `within`, when nothing between the two assigns a variable of `o.n`: any
   * other change to it is an effect, which `within` then has anyway.
   */
  isPrimitive(e: ts.Expression, within: ts.Node, assigned: ReadonlySet<ts.Symbol>): boolean {
    return this.of(e).every(isPrimitive) || this.isTestedIn(unwrap(e), within, assigned);
  }

  private isTestedIn(e: ts.Expression, within: ts.Node, assigned: ReadonlySet<ts.Symbol>): boolean {
    if (!ts.isPropertyAccessExpression(e) && !ts.isElementAccessExpression(e)) return false;
    let isAssigned = false;
    const visit = (n: ts.Node): void => {
      const variable = ts.isIdentifier(n) && variableOf(this.checker, n);
      if (variable && assigned.has(variable)) isAssigned = true;
      ts.forEachChild(n, visit);
    };
    visit(e);
    if (isAssigned) return false;
    for (let node: ts.Node = e; node !== within && node.parent; node = node.parent) {
      const { parent } = node;
      if (ts.isFunctionLike(parent) || ts.isStatement(parent)) return false;
      if (ts.isConditionalExpression(parent) && parent.condition !== node) {
        if (this.saysPrimitive(parent.condition, parent.whenTrue === node, e)) return true;
      } else if (ts.isBinaryExpression(parent) && parent.right === node) {
        const { kind } = parent.operatorToken;
        const isAnd = kind === ts.SyntaxKind.AmpersandAmpersandToken;
        if (!isAnd && kind !== ts.SyntaxKind.BarBarToken) continue;
        if (this.saysPrimitive(parent.left, isAnd, e)) return true;
      }
    }
    return false;
  }

  /** Does `condition` being `truth` say that `e` is a primitive? */
  private saysPrimitive(condition: ts.Expression, truth: boolean, e: ts.Expression): boolean {
    const test = unwrap(condition);
    if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken) {
      return this.saysPrimitive(test.operand, !truth, e);
    }
    if (!ts.isBinaryExpression(test)) return false;
    const { kind } = test.operatorToken;
    if (kind === (truth ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken)) {
      return this.saysPrimitive(test.left, truth, e) || this.saysPrimitive(test.right, truth, e);
    }
    const equal = truth
      ? kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.EqualsEqualsToken
      : kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        kind === ts.SyntaxKind.ExclamationEqualsToken;
    const [left, right] = [unwrap(test.left), unwrap(test.right)];
    return (
      equal &&
      ts.isTypeOfExpression(left) &&
      ts.isStringLiteralLike(right) &&
      right.text !== "object" &&
      right.text !== "function" &&
      this.isSame(unwrap(left.expression), e)
    );
  }

  /** Do `a` and `b` read the same place? */
  private isSame(a: ts.Expression, b: ts.Expression): boolean {
    if (ts.isIdentifier(a) && ts.isIdentifier(b)) {
      return variableOf(this.checker, a) === variableOf(this.checker, b);
    }
    if (ts.isPropertyAccessExpression(a) && ts.isPropertyAccessExpression(b)) {
      return a.name.text === b.name.text && this.isSame(unwrap(a.expression), unwrap(b.expression));
    }
    if (ts.isElementAccessExpression(a) && ts.isElementAccessExpression(b)) {
      return (
        this.isSame(unwrap(a.expression), unwrap(b.expression)) &&
        this.isSame(unwrap(a.argumentExpression), unwrap(b.argumentExpression))
      );
    }
    if (ts.isLiteralExpression(a) && ts.isLiteralExpression(b)) {
      return a.kind === b.kind && a.text === b.text;
    }
    return a.kind === ts.SyntaxKind.ThisKeyword && b.kind === ts.SyntaxKind.ThisKeyword;
  }
}
