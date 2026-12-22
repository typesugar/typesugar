/**
 * What running a piece of code can change (PEP-069 Wave 3, BUILD-TIME ONLY).
 *
 * A fact about a variable ends when it is assigned; one about a property or an
 * element ends at the next effect. An effect is everything not known to be
 * harmless, because any code that runs may change any object. The harmless
 * list: literals; reading a name, a property or an element, unless it runs a
 * getter; operators whose operands are primitives, or that never convert them
 * (`===`, `!`, `&&`, `typeof`); assigning a local variable; array and object
 * literals without a spread; creating a function; iterating an array or a
 * string; and the built-ins a contract condition may call, without a callback.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  declaredExportOf,
  globalRegistry,
  type MacroContext,
} from "@typesugar/core";
import type { ContractLabelKind } from "../parser/contract-block.js";
import { callsBuiltin } from "../parser/purity.js";
import { isArrayOrString, isPrimitive, kindOf, unwrap } from "./values.js";
import { variableOf } from "./variables.js";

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
/** Array readers that convert elements to strings, or ask them how to be joined. */
const CONVERTS_ELEMENTS = new Set(["concat", "flat", "join"]);

export class Effects {
  private readonly checker: ts.TypeChecker;

  constructor(
    private readonly ctx: MacroContext,
    /** Which labels are contract blocks in this file. */
    private readonly labelKind: ContractLabelKind
  ) {
    this.checker = ctx.typeChecker;
  }

  /** What running `node` (a statement or an expression, as written) can change. */
  of(node: ts.Node): Changes {
    const variables = new Set<ts.Symbol>();
    let effect = false;
    let mayReturn = false;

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
      return this.runsGetter(this.checker.getSymbolAtLocation(n.name));
    }
    if (ts.isElementAccessExpression(n)) return !this.isPlainElement(n);
    if (ts.isBinaryExpression(n)) return this.converts(n);
    if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
      return n.operator !== ts.SyntaxKind.ExclamationToken && !this.isPrimitive(n.operand);
    }
    if (ts.isTemplateSpan(n)) return !this.isPrimitive(n.expression);
    if (ts.isComputedPropertyName(n)) return !this.isPrimitive(n.expression);
    if (ts.isForOfStatement(n)) {
      return n.awaitModifier !== undefined || !this.isArrayOrString(n.expression);
    }
    if (ts.isArrayBindingPattern(n)) return !this.isArrayOrString(n);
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

  private isPrimitive(node: ts.Expression): boolean {
    return isPrimitive(this.checker.getTypeAtLocation(node));
  }

  private isArrayOrString(node: ts.Node): boolean {
    return isArrayOrString(this.checker, this.checker.getTypeAtLocation(node));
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
          kindOf(this.checker, this.checker.getTypeAtLocation(e)) === "nullish";
        if (isNullish(n.left) || isNullish(n.right)) return false;
        break;
      }
      case ts.SyntaxKind.InKeyword:
      case ts.SyntaxKind.InstanceOfKeyword:
        return true;
    }
    return !this.isPrimitive(n.left) || !this.isPrimitive(n.right);
  }

  /** A property the checker cannot find may be a getter too. */
  private runsGetter(property: ts.Symbol | undefined): boolean {
    return (
      property === undefined ||
      (property.declarations ?? []).some(
        (d) =>
          ts.isGetAccessorDeclaration(d) &&
          !this.ctx.program.isSourceFileDefaultLibrary(d.getSourceFile())
      )
    );
  }

  private isPlainElement(n: ts.ElementAccessExpression): boolean {
    const type = this.checker.getTypeAtLocation(n.expression);
    const key = this.checker.getTypeAtLocation(n.argumentExpression);
    if (isArrayOrString(this.checker, type)) {
      return kindOf(this.checker, key) === "number";
    }
    if (key.isStringLiteral() || key.isNumberLiteral()) {
      const property = this.checker.getPropertyOfType(type, String(key.value));
      if (property) return !this.runsGetter(property);
    }
    return isPrimitive(key) && this.checker.getIndexInfosOfType(type).length > 0;
  }

  /** Does binding `element` out of an object run a getter? */
  private bindsByCode(pattern: ts.ObjectBindingPattern, element: ts.BindingElement): boolean {
    if (element.dotDotDotToken) return true; // reads every property there is
    const name = element.propertyName ?? element.name;
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return true;
    const type = this.checker.getTypeAtLocation(pattern);
    return this.runsGetter(this.checker.getPropertyOfType(type, name.text));
  }

  /** A listed built-in with only primitive arguments, so with no callback and nothing to convert. */
  private isHarmlessCall(call: ts.CallExpression): boolean {
    if (!callsBuiltin(this.ctx.program, call)) return false;
    const callee = unwrap(call.expression);
    if (
      ts.isPropertyAccessExpression(callee) &&
      CONVERTS_ELEMENTS.has(callee.name.text) &&
      !this.isPrimitive(callee.expression)
    ) {
      return false;
    }
    return call.arguments.every((a) => !ts.isSpreadElement(a) && this.isPrimitive(a));
  }

  private runsAtBuild(call: ts.CallExpression): boolean {
    const target = declaredExportOf(this.checker, unwrap(call.expression));
    return target?.module === "@typesugar/macros" && target.name === "comptime";
  }

  /**
   * A call or template of a macro this file knows nothing about. By the name
   * its declaration has, whichever package that is: a function that only
   * shares a macro's name costs a proof, never a check.
   */
  private isUnknownMacro(n: ts.Node): boolean {
    const callee = ts.isCallExpression(n)
      ? unwrap(n.expression)
      : ts.isTaggedTemplateExpression(n)
        ? unwrap(n.tag)
        : undefined;
    if (!callee) return false;
    const target = declaredExportOf(this.checker, callee);
    if (target && EXPRESSION_ONLY.has(target.module)) return false;
    if (ts.isCallExpression(n) && this.runsAtBuild(n)) return false;
    const name = target?.name ?? (ts.isIdentifier(callee) ? callee.text : undefined);
    const kind = ts.isCallExpression(n) ? "expression" : "tagged-template";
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
