/**
 * The types of values the checker calls `any` (PEP-069 Wave 1, BUILD-TIME ONLY).
 *
 * `result` in a postcondition and `self` in an `@invariant` have no type of
 * their own: nothing the user wrote says what they are. Neither has anything
 * read from them, or the parameters of a function passed to one of their
 * methods (`result.every((s) => s.trim() === s)`). This works those types out
 * from the one the function returns, or the class.
 */

import * as ts from "typescript";
import { arrayTypeOf, isSyntheticNode } from "@typesugar/core";
import { quantifierNamed } from "../prover/quantifiers.js";

/**
 * A name the checker gives no type, and the type it stands for: `result` in a
 * postcondition (an implicit name, or a parameter of `ensures: (result) =>`,
 * which nothing types), or an `@invariant`'s untyped `(self) =>`.
 */
export interface Subject {
  readonly name: string;
  readonly type: ts.Type | undefined;
}

/** The value an `ensures:` block of `fn` calls `name`: what it returns, awaited. */
export function resultSubject(
  program: ts.Program,
  fn: ts.SignatureDeclaration,
  name: string | undefined
): Subject | undefined {
  if (name === undefined || isSyntheticNode(fn)) return undefined;
  const checker = program.getTypeChecker();
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) return undefined;
  const returned = checker.getReturnTypeOfSignature(signature);
  const isAsync = (ts.canHaveModifiers(fn) ? (ts.getModifiers(fn) ?? []) : []).some(
    (m) => m.kind === ts.SyntaxKind.AsyncKeyword
  );
  return { name, type: isAsync ? checker.getAwaitedType(returned) : returned };
}

/** The instance an `@invariant` predicate on `target` calls `self`. */
export function selfSubject(
  program: ts.Program,
  target: ts.ClassDeclaration,
  predicate: ts.Expression
): Subject | undefined {
  const name = ts.isArrowFunction(predicate) && predicate.parameters[0]?.name;
  if (!name || !ts.isIdentifier(name) || isSyntheticNode(target)) return undefined;
  return { name: name.text, type: program.getTypeChecker().getTypeAtLocation(target) };
}

/** `(f)`, `f!`, `f as F`: the expression inside. */
export function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

type InlineFunction = ts.ArrowFunction | ts.FunctionExpression;
type Declared = ts.ParameterDeclaration | ts.VariableDeclaration | ts.BindingElement;

/** The types of the expressions in one condition. */
export class ConditionTypes {
  private readonly checker: ts.TypeChecker;

  constructor(
    program: ts.Program,
    private readonly condition: ts.Node,
    private readonly subject: Subject | undefined
  ) {
    this.checker = program.getTypeChecker();
  }

  typeOf(node: ts.Expression): ts.Type {
    return this.fromSubject(node) ?? this.checker.getTypeAtLocation(node);
  }

  /** The type of what a destructuring pattern takes apart. */
  typeOfPattern(pattern: ts.BindingPattern): ts.Type {
    const type = this.checker.getTypeAtLocation(pattern);
    return type.flags & ts.TypeFlags.Any ? (this.declared(pattern.parent) ?? type) : type;
  }

  /** The property a read of the subject, or of something from it, finds. */
  propertyFromSubject(node: ts.PropertyAccessExpression): ts.Symbol | undefined {
    const of = this.fromSubject(node.expression);
    return of && this.property(of, node.name.text);
  }

  /** The type of an expression that comes from the subject, else undefined. */
  fromSubject(expression: ts.Expression): ts.Type | undefined {
    if (!this.subject) return undefined;
    if (ts.isAsExpression(expression)) return undefined; // the checker knows this one
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isNonNullExpression(expression) ||
      ts.isSatisfiesExpression(expression)
    ) {
      return this.fromSubject(expression.expression);
    }
    const node = expression;
    if (ts.isIdentifier(node)) {
      const declarations = this.checker.getSymbolAtLocation(node)?.declarations ?? [];
      const inside = declarations.find((d) => this.declaredInCondition(d));
      if (inside) return isDeclared(inside) ? this.declared(inside) : undefined;
      return node.text === this.subject.name ? this.subject.type : undefined;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const property = this.propertyFromSubject(node);
      return property && this.checker.getTypeOfSymbolAtLocation(property, node);
    }
    if (ts.isElementAccessExpression(node)) {
      const of = this.fromSubject(node.expression);
      return of && this.element(of);
    }
    if (ts.isCallExpression(node)) return this.returned(node);
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 1) {
      const [only] = node.elements;
      const from = ts.isSpreadElement(only) ? this.fromSubject(only.expression) : undefined;
      const element = from && this.iterated(from);
      return element && this.arrayFrom(from, element);
    }
    return undefined;
  }

  private property(of: ts.Type, name: string): ts.Symbol | undefined {
    return this.checker.getPropertyOfType(this.checker.getNonNullableType(of), name);
  }

  private element(of: ts.Type): ts.Type | undefined {
    return this.checker.getIndexTypeOfType(
      this.checker.getNonNullableType(of),
      ts.IndexKind.Number
    );
  }

  /** What `for…of` or a spread reads from an array, a `Map` or a `Set`. */
  private iterated(of: ts.Type): ts.Type | undefined {
    if (this.element(of)) return this.element(of);
    // Map<K, V>.entries(): MapIterator<[K, V]>; Set<T>.values(): SetIterator<T>.
    const method = this.property(of, "get") ? "entries" : "values";
    const property = this.property(of, method);
    const signature =
      property &&
      this.checker.getTypeOfSymbolAtLocation(property, this.condition).getCallSignatures()[0];
    const iterator = signature?.getReturnType();
    return iterator && isReference(iterator)
      ? this.checker.getTypeArguments(iterator)[0]
      : undefined;
  }

  /**
   * The type of `[...of]`, whose elements are `element`. Taken from what `of` offers
   * where it can be: TypeScript 7's checker can't make a type (PEP-072).
   */
  private arrayFrom(of: ts.Type, element: ts.Type): ts.Type | undefined {
    const spread = this.checker.getNonNullableType(of);
    const isArrayOfElement = (type: ts.Type) =>
      this.checker.isArrayType(type) &&
      this.checker.getTypeArguments(type as ts.TypeReference)[0] === element &&
      this.property(type, "push") !== undefined; // A readonly array has none.
    if (isArrayOfElement(spread)) return spread;
    // `slice` of a readonly array or a tuple, `split` of a string.
    const copies = ["slice", "split"].flatMap((name) => {
      const method = this.property(spread, name);
      const type = method && this.checker.getTypeOfSymbolAtLocation(method, this.condition);
      return type ? type.getCallSignatures().map((s) => s.getReturnType()) : [];
    });
    return copies.find(isArrayOfElement) ?? arrayTypeOf(this.checker, element);
  }

  /**
   * What `call` returns. Of several overloads, the ones it can't be are left
   * out: with other argument counts, and with a type guard where it passes an
   * inline function that isn't one (`filter`).
   */
  private returned(call: ts.CallExpression): ts.Type | undefined {
    const signatures = this.signatures(call).filter((signature) => {
      const { parameters } = signature;
      if (call.arguments.length > parameters.length) return false;
      return parameters.every((parameter, i) => {
        const argument = call.arguments[i];
        const declaration = parameter.valueDeclaration;
        if (!argument) {
          return (
            declaration !== undefined &&
            ts.isParameter(declaration) &&
            (declaration.questionToken !== undefined || declaration.dotDotDotToken !== undefined)
          );
        }
        const value = unwrap(argument);
        if (!isInlineFunction(value) || (value.type && ts.isTypePredicateNode(value.type))) {
          return true;
        }
        return !this.callable(this.checker.getTypeOfSymbolAtLocation(parameter, call)).some((s) =>
          this.checker.getTypePredicateOfSignature(s)
        );
      });
    });
    return same(signatures.map((s) => s.getReturnType()));
  }

  private signatures(call: ts.CallExpression): readonly ts.Signature[] {
    return this.fromSubject(call.expression)?.getCallSignatures() ?? [];
  }

  private callable(type: ts.Type): readonly ts.Signature[] {
    return this.checker.getNonNullableType(type).getCallSignatures();
  }

  /** The type of a variable the condition declares without one. */
  private declared(declaration: Declared): ts.Type | undefined {
    if (ts.isBindingElement(declaration)) {
      const pattern = declaration.parent;
      if (declaration.dotDotDotToken) return undefined;
      const of = this.typeOfPattern(pattern);
      if (ts.isArrayBindingPattern(pattern)) {
        const at = this.property(of, String(pattern.elements.indexOf(declaration)));
        return at ? this.checker.getTypeOfSymbolAtLocation(at, declaration) : this.element(of);
      }
      const name = declaration.propertyName ?? declaration.name;
      const property = ts.isIdentifier(name) ? this.property(of, name.text) : undefined;
      return property && this.checker.getTypeOfSymbolAtLocation(property, declaration);
    }
    if (declaration.type) return this.checker.getTypeFromTypeNode(declaration.type);
    if (ts.isVariableDeclaration(declaration)) {
      if (declaration.initializer) return this.fromSubject(declaration.initializer);
      const loop = declaration.parent.parent;
      const over = ts.isForOfStatement(loop) ? this.fromSubject(loop.expression) : undefined;
      return over && this.iterated(over);
    }
    return this.parameter(declaration);
  }

  /** `s` in `result.every((s) => ...)` or `forall(result, (s) => ...)`: what it is passed. */
  private parameter(declaration: ts.ParameterDeclaration): ts.Type | undefined {
    const fn = declaration.parent;
    if (!isInlineFunction(fn) || declaration.dotDotDotToken) return undefined;
    let argument: ts.Node = fn;
    while (ts.isParenthesizedExpression(argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (!ts.isCallExpression(call)) return undefined;
    const at = call.arguments.indexOf(argument as ts.Expression);
    const index = fn.parameters.indexOf(declaration);
    if (at === 1 && quantifierNamed(this.checker, call.expression)) {
      const over = this.fromSubject(call.arguments[0]);
      return over && (index === 0 ? this.element(over) : this.checker.getNumberType());
    }
    const passed = this.signatures(call).flatMap((signature) => {
      const parameter = signature.parameters[at];
      if (!parameter) return [];
      return this.callable(this.checker.getTypeOfSymbolAtLocation(parameter, call)).map(
        (s) => s.parameters[index]
      );
    });
    if (passed.some((p) => p === undefined)) return undefined;
    return same(passed.map((p) => this.checker.getTypeOfSymbolAtLocation(p, call)));
  }

  /** Does the condition declare this itself? (An `@invariant`'s `self` isn't its own.) */
  private declaredInCondition(declaration: ts.Declaration): boolean {
    if (declaration.parent === this.condition) return false;
    for (let n: ts.Node = declaration; n; n = n.parent) if (n === this.condition) return true;
    return false;
  }
}

function isInlineFunction(node: ts.Node): node is InlineFunction {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function isDeclared(node: ts.Declaration): node is Declared {
  return ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node);
}

function isReference(type: ts.Type): type is ts.TypeReference {
  return ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
}

/** The one type they all are (by identity), else undefined. */
function same(types: readonly ts.Type[]): ts.Type | undefined {
  return types.length > 0 && types.every((t) => t === types[0]) ? types[0] : undefined;
}
