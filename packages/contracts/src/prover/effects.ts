/**
 * What running a piece of code can change (PEP-069 Wave 3, BUILD-TIME ONLY).
 *
 * A fact about a variable ends when it is assigned; one about a property or an
 * element ends at the next effect. An effect is everything not known to be
 * harmless, because any code that runs may change any object. The harmless
 * list: literals; reading a name, a property or an element, unless it runs a
 * getter (an `accessor` field counts as one, since a subclass may override it);
 * operators whose operands are primitives, or that never convert them (`===`,
 * `!`, `&&`, `typeof`); assigning a local variable; array and object literals
 * without a spread; creating a function; iterating a string; the built-ins a
 * condition may call, on a primitive or a global object and with primitive
 * arguments; and `forall` or `exists` over an array or a `range`, with a
 * predicate made of these. A method of any other object is not on the list, nor
 * is iterating an array: a subclass may have its own.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  declaredExportOf,
  globalRegistry,
  tagParts,
  type MacroContext,
} from "@typesugar/core";
import type { ContractLabelKind } from "../parser/contract-block.js";
import { callsBuiltin } from "./builtin-calls.js";
import { CurrentTypes } from "./current-types.js";
import {
  elementTypeOf,
  isArrayOrString,
  quantifierCall,
  rangeCall,
  takesElement,
} from "./quantifiers.js";
import { isPrimitive, kindOf, unwrap } from "./values.js";
import { variableOf, type Variables } from "./variables.js";

export interface Changes {
  /** The variables assigned. */
  readonly variables: ReadonlySet<ts.Symbol>;
  /** Can anything else have changed? */
  readonly effect: boolean;
  /** Is there a macro in it whose expansion may return from the function? */
  readonly mayReturn: boolean;
}

/** Macros that expand to an expression and never return: contracts' own, type-system's, comptime. */
const EXPRESSION_ONLY = new Set(["@typesugar/contracts", "@typesugar/type-system"]);

export class Effects {
  private readonly checker: ts.TypeChecker;
  private readonly types: CurrentTypes;
  /** What `of` is reading, and the variables assigned in it so far. */
  private reading: {
    readonly node: ts.Node;
    readonly assigned: ReadonlySet<ts.Symbol>;
    readonly trustsArrays: boolean;
  };

  constructor(
    private readonly ctx: MacroContext,
    root: ts.Node,
    variables: Variables,
    /** Which labels are contract blocks in this file. */
    private readonly labelKind: ContractLabelKind
  ) {
    this.checker = ctx.typeChecker;
    this.types = new CurrentTypes(ctx.typeChecker, variables);
    this.reading = { node: root, assigned: new Set(), trustsArrays: false };
  }

  /**
   * What running `node` (a statement or an expression, as written) can change.
   * With `trustsArrays`, a `for…of` over a value declared an array runs no code
   * but its own body.
   */
  of(node: ts.Node, { trustsArrays = false } = {}): Changes {
    const variables = new Set<ts.Symbol>();
    let effect = false;
    let mayReturn = false;
    this.reading = { node, assigned: variables, trustsArrays };

    const visit = (n: ts.Node): void => {
      if (ts.isExpressionWithTypeArguments(n)) return visit(n.expression);
      if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
      if (ts.isFunctionLike(n)) {
        // Creating one runs nothing but a computed name.
        const name = ts.getNameOfDeclaration(n);
        if (name && ts.isComputedPropertyName(name)) visit(name);
        return;
      }
      if (ts.isLabeledStatement(n)) {
        const kind = this.labelKind(n.label.text);
        if (kind === "requires" || kind === "ensures") return; // not part of the body
        if (!kind && this.ctx.labelBinding(n.label.text)) effect = mayReturn = true;
      }
      const elements = ts.isCallExpression(n) && this.elementsRead(n);
      if (elements) return elements.forEach(visit);
      if (this.isMacroStatement(n) || this.isUnknownMacro(n)) effect = mayReturn = true;
      if (this.isEffect(n)) effect = true;
      for (const target of assignmentTargets(n)) {
        const variable = ts.isIdentifier(target) ? variableOf(this.checker, target) : undefined;
        if (variable) variables.add(variable);
        else effect = true;
      }
      if ((ts.isVariableDeclaration(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) {
        const variable = this.checker.getSymbolAtLocation(n.name);
        if (variable) variables.add(variable);
      }
      if (ts.isCallExpression(n) && this.runsAtBuild(n)) return;
      ts.forEachChild(n, visit);
    };
    visit(node);
    return { variables, effect, mayReturn };
  }

  /** Is `n` itself (its parts aside) anything but the harmless list? */
  private isEffect(n: ts.Node): boolean {
    if (ts.isCallExpression(n)) return !this.runsAtBuild(n) && !this.isHarmlessCall(n);
    if (ts.isPropertyAccessExpression(n)) {
      return this.runGetter(this.types.propertiesOf(n));
    }
    if (ts.isElementAccessExpression(n)) return !this.isPlainElement(n);
    if (ts.isBinaryExpression(n)) return this.converts(n);
    if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
      return n.operator !== ts.SyntaxKind.ExclamationToken && !this.isPrimitive(n.operand);
    }
    if (ts.isTemplateSpan(n)) return !this.isPrimitive(n.expression);
    if (ts.isComputedPropertyName(n)) return !this.isPrimitive(n.expression);
    if (ts.isForOfStatement(n)) {
      return n.awaitModifier !== undefined || !this.isQuietLoop(n.expression);
    }
    if (ts.isArrayBindingPattern(n)) return true; // iterates
    if (ts.isObjectBindingPattern(n)) return n.elements.some((e) => this.bindsByCode(n, e));
    if (ts.isVariableDeclarationList(n)) return isUsing(n);
    return (
      ts.isNewExpression(n) ||
      ts.isDeleteExpression(n) ||
      ts.isAwaitExpression(n) ||
      ts.isYieldExpression(n) ||
      ts.isTaggedTemplateExpression(n) ||
      ts.isSpreadElement(n) ||
      ts.isSpreadAssignment(n) ||
      ts.isForInStatement(n) ||
      ts.isClassLike(n) ||
      ts.isEnumDeclaration(n) ||
      ts.isModuleDeclaration(n) ||
      ts.isWithStatement(n) ||
      ts.isJsxElement(n) ||
      ts.isJsxSelfClosingElement(n) ||
      ts.isJsxFragment(n)
    );
  }

  /** Is `node` a primitive, whatever has run since a test said so? */
  private isPrimitive(node: ts.Expression): boolean {
    return this.types.isPrimitive(node, this.reading.node, this.reading.assigned);
  }

  private isQuietLoop(over: ts.Expression): boolean {
    if (this.isPrimitive(over)) return true;
    const array = this.reading.trustsArrays ? this.types.declared(over) : undefined;
    return array !== undefined && elementTypeOf(this.checker, array) !== undefined;
  }

  /** Does iterating `node` run no code but the loop's? */
  iteratesQuietly(node: ts.Expression): boolean {
    return this.types.of(node).every(isPrimitive);
  }

  /** Could this operator call `valueOf`, `toString`, a proxy's trap or `Symbol.hasInstance`? */
  private converts(n: ts.BinaryExpression): boolean {
    switch (n.operatorToken.kind) {
      case ts.SyntaxKind.CommaToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return false;
      case ts.SyntaxKind.EqualsToken: {
        // `[a, b] = xs` iterates, `({ a } = o)` reads properties.
        const target = unwrap(n.left);
        return ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target);
      }
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken: {
        // `x == null` converts nothing.
        const isNullish = (e: ts.Expression): boolean =>
          this.types.of(e).every((type) => kindOf(this.checker, type) === "nullish");
        if (isNullish(n.left) || isNullish(n.right)) return false;
        break;
      }
      case ts.SyntaxKind.InKeyword:
      case ts.SyntaxKind.InstanceOfKeyword:
        return true;
    }
    return !this.isPrimitive(n.left) || !this.isPrimitive(n.right);
  }

  /** May reading one of `properties` run a getter? If none was found, it may. */
  private runGetter(properties: readonly ts.Symbol[]): boolean {
    return properties.length === 0 || properties.some((p) => this.isGetter(p));
  }

  private isGetter(property: ts.Symbol): boolean {
    return (property.declarations ?? []).some(
      (d) =>
        (ts.isGetAccessorDeclaration(d) || ts.isAutoAccessorPropertyDeclaration(d)) &&
        !this.ctx.program.isSourceFileDefaultLibrary(d.getSourceFile())
    );
  }

  private isPlainElement(n: ts.ElementAccessExpression): boolean {
    const keys = this.types.of(n.argumentExpression);
    return this.types.objects(n.expression).every((type) => {
      if (isArrayOrString(this.checker, type)) {
        return keys.every((key) => kindOf(this.checker, key) === "number");
      }
      const [key] = keys;
      if (keys.length === 1 && (key.isStringLiteral() || key.isNumberLiteral())) {
        const property = this.checker.getPropertyOfType(type, String(key.value));
        if (property) return !this.isGetter(property);
      }
      return (
        this.isPrimitive(n.argumentExpression) &&
        this.checker.getIndexInfosOfType(type).length > 0 &&
        // The key may be the name of any property the type has beside them.
        !this.checker.getPropertiesOfType(type).some((p) => this.isGetter(p))
      );
    });
  }

  /** Does binding `element` out of an object run a getter? */
  private bindsByCode(pattern: ts.ObjectBindingPattern, element: ts.BindingElement): boolean {
    if (element.dotDotDotToken) return true; // reads every property there is
    const name = element.propertyName ?? element.name;
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return true;
    const { parent } = pattern;
    const types =
      ts.isVariableDeclaration(parent) && parent.initializer
        ? this.types.objects(parent.initializer)
        : [this.checker.getTypeAtLocation(pattern)];
    return this.runGetter(this.types.propertiesNamed(types, name.text));
  }

  /**
   * The parts of a `forall` or `exists` that run no code but their own: what it
   * goes over and what its predicate returns. Undefined for any other call, and
   * for one whose array may be of a class, or whose elements may be something
   * else than the predicate says.
   */
  private elementsRead(call: ts.CallExpression): readonly ts.Expression[] | undefined {
    const quantifier = quantifierCall(this.checker, call);
    if (!quantifier) return undefined;
    const { over, parameters, body } = quantifier;
    if (rangeCall(this.checker, unwrap(over))) return [over, body];
    const array = this.types.declared(over);
    // The predicate's parameter has its type from the one TypeScript sees here.
    if (!array || array !== this.checker.getTypeAtLocation(over)) return undefined;
    const elementType = elementTypeOf(this.checker, array);
    return elementType && takesElement(this.checker, parameters[0], elementType)
      ? [over, body]
      : undefined;
  }

  private isHarmlessCall(call: ts.CallExpression): boolean {
    const bounds = rangeCall(this.checker, call);
    if (bounds) return bounds.every((bound) => this.isPrimitive(bound));
    const callee = unwrap(call.expression);
    // `o.s.trim()`: is `o.s` still a string? (`Math` in `Math.max(1, 2)` never was.)
    if (
      ts.isPropertyAccessExpression(callee) &&
      isPrimitive(this.checker.getTypeAtLocation(callee.expression)) &&
      !this.isPrimitive(callee.expression)
    ) {
      return false;
    }
    return (
      callsBuiltin(this.ctx.program, call) &&
      call.arguments.every((a) => !ts.isSpreadElement(a) && this.isPrimitive(a))
    );
  }

  /** Is `call` one of `comptime`, whose argument runs only in the build? */
  runsAtBuild(call: ts.CallExpression): boolean {
    const target = declaredExportOf(this.checker, unwrap(call.expression));
    return target?.module === "@typesugar/macros" && target.name === "comptime";
  }

  /**
   * A call or template of a macro this file knows nothing about. By the name
   * its declaration has, whichever package that is: a function that only
   * shares a macro's name costs a proof, never a check.
   */
  isUnknownMacro(n: ts.Node): boolean {
    if (ts.isCallExpression(n)) {
      return !this.runsAtBuild(n) && this.isMacroCallee(unwrap(n.expression), "expression");
    }
    if (!ts.isTaggedTemplateExpression(n)) return false;
    // name.member`...` is a use of the macro `name` (`memberTags`).
    const base = tagParts(n.tag)?.base;
    return [unwrap(n.tag), base].some((tag) => tag && this.isMacroCallee(tag, "tagged-template"));
  }

  private isMacroCallee(callee: ts.Expression, kind: "expression" | "tagged-template"): boolean {
    const target = declaredExportOf(this.checker, callee);
    if (target && EXPRESSION_ONLY.has(target.module)) return false;
    const name = target?.name ?? (ts.isIdentifier(callee) ? callee.text : undefined);
    return name !== undefined && globalRegistry.getCandidates(name, kind).length > 0;
  }

  /** `/** @macro *\/ const x = ...`: the macro replaces the statement. */
  private isMacroStatement(n: ts.Node): boolean {
    return (
      ts.isVariableStatement(n) &&
      ts
        .getJSDocTags(n)
        .some((tag) => globalRegistry.getCandidates(tag.tagName.text, "attribute").length > 0)
    );
  }
}

/** `using x = ...` or `await using x = ...`: disposing of it at the end of the block runs code. */
export function isUsing(list: ts.VariableDeclarationList): boolean {
  // `Const` and `Using` share no bit, but `AwaitUsing` is both.
  return (list.flags & ts.NodeFlags.Using) === ts.NodeFlags.Using;
}
