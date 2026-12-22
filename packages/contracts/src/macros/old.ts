/**
 * old() — Pre-Call Value Capture
 *
 * Used inside ensures() to reference the value of an expression
 * as it was before the function body executed.
 *
 * The @contract macro (or ensures() macro) finds all old() calls,
 * hoists their arguments into variables at the top of the function,
 * and replaces old(expr) with the hoisted variable reference.
 *
 * @example
 * ```typescript
 * function increment(counter: Counter): void {
 *   ensures(counter.value === old(counter.value) + 1);
 *   counter.value++;
 * }
 *
 * // Transforms to:
 * function increment(counter: Counter): void {
 *   const __old_0__ = counter.value;
 *   counter.value++;
 *   (counter.value === __old_0__ + 1) || (() => { throw ... })();
 * }
 * ```
 */

import * as ts from "typescript";
import {
  declaredExportOf,
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
} from "@typesugar/core";

/**
 * Collected old() captures for the current function being processed.
 * The ensures() and @contract macros use this to hoist captures.
 */
export interface OldCapture {
  /** The original expression inside old(...) */
  expression: ts.Expression;
  /** The generated variable name for the captured value */
  variableName: ts.Identifier;
  /** The source text of the expression (for error messages) */
  sourceText: string;
}

/**
 * Scan an expression tree for old() calls and collect captures.
 * Returns the expression with old(expr) replaced by variable references,
 * and the list of captures that need to be hoisted. `result` is the name the
 * postcondition gives the returned value.
 *
 * The argument runs once, when the function is entered. An `old()` that cannot
 * is reported: one that reads what exists only later, or one that could throw
 * at entry although the condition guards it (`x === null || old(x.n) > 0`).
 */
export function extractOldCaptures(
  ctx: MacroContext,
  expression: ts.Expression,
  result?: string
): { rewritten: ts.Expression; captures: OldCapture[] } {
  const captures: OldCapture[] = [];

  /** `guarded`: only evaluated for some values, behind `&&`, `||`, `??` or `?:`. */
  function visit(node: ts.Node, guarded: boolean): ts.Node {
    if (ts.isCallExpression(node) && isOld(ctx, node.expression)) {
      if (node.arguments.length !== 1) {
        ctx.reportError(node, "old() expects exactly one argument");
        return node;
      }

      const arg = node.arguments[0];
      const late = findLateName(ctx, arg, expression, result);
      if (late) {
        ctx.reportError(
          node,
          `old() is evaluated when the function is entered, and \`${late}\` does not exist yet. ` +
            `Take the old value of the whole array or object instead: old(xs.slice())[i].`
        );
        return arg;
      }
      if (guarded && reliesOnGuard(ctx, arg)) {
        ctx.reportError(
          node,
          `old() is evaluated when the function is entered, whatever the condition around it says, ` +
            `so it can throw here. Move the test inside it: old(x === null ? null : x.n).`
        );
        return arg;
      }
      const varName = ctx.generateUniqueName("old");
      const sourceText = arg.getText?.() ?? "expr";

      captures.push({
        expression: arg,
        variableName: varName,
        sourceText,
      });

      return varName;
    }

    return ts.visitEachChild(
      node,
      (child) => visit(child, guarded || isGuarded(node, child)),
      ctx.transformContext
    );
  }

  const rewritten = ts.visitNode(expression, (node) => visit(node, false)) as ts.Expression;
  return { rewritten, captures };
}

/** Does `parent` evaluate its operand `child` only for some values? */
function isGuarded(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isConditionalExpression(parent)) return child !== parent.condition;
  return (
    ts.isBinaryExpression(parent) &&
    child === parent.right &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(parent.operatorToken.kind)
  );
}

/** A name in `argument` for something the condition declares, or for the result. */
function findLateName(
  ctx: MacroContext,
  argument: ts.Expression,
  condition: ts.Expression,
  result: string | undefined
): string | undefined {
  const within = (node: ts.Node, outer: ts.Node) => {
    for (let n: ts.Node = node; n; n = n.parent) if (n === outer) return true;
    return false;
  };
  const visit = (node: ts.Node): string | undefined => {
    if (ts.isIdentifier(node) && !isSyntheticNode(node) && !isPropertyName(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? ctx.typeChecker.getShorthandAssignmentValueSymbol(node.parent)
        : ctx.typeChecker.getSymbolAtLocation(node);
      const declarations = (symbol?.declarations ?? []).filter((d) => !within(d, argument));
      if (declarations.some((d) => within(d, condition))) return node.text;
      if (node.text === result && declarations.length === (symbol?.declarations ?? []).length) {
        return node.text;
      }
    }
    return ts.forEachChild(node, visit);
  };
  return visit(argument);
}

/** `p` in `o.p` or `{ p: 1 }`: not a variable. */
function isPropertyName(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node)
  );
}

/**
 * Does `argument` rely on a test outside it: does it use a value as a type the
 * test narrowed it to (`x` as not null in `x === null || old(x.n) > 0`)? One
 * that makes its own test (`old(x?.n)`) doesn't. An `any` may be anything, so
 * reading a property of it does.
 */
function reliesOnGuard(ctx: MacroContext, argument: ts.Expression): boolean {
  const checker = ctx.typeChecker;
  const isNarrowed = (node: ts.Expression): boolean => {
    if (isSyntheticNode(node)) return true;
    const now = checker.getTypeAtLocation(node);
    if (now.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return false;
    let declared = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    // A default value replaces `undefined`.
    if (ts.isParameter(declaration) && declaration.initializer) {
      declared = checker.getNonNullableType(declared);
    }
    const left = now.isUnion() ? now.types : [now];
    return (declared.isUnion() ? declared.types : [declared]).some(
      (t) => !(t.flags & ts.TypeFlags.Literal) && !left.includes(t) && declared !== now
    );
  };
  /** Is `node` read from, called, or passed on, so that its type matters? */
  const isUsed = (node: ts.Expression): boolean => {
    const { parent } = node;
    if (node === argument || !ts.isExpression(parent)) return false;
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
      return parent.expression === node && !parent.questionDotToken;
    }
    return ts.isCallExpression(parent) ? !parent.questionDotToken : ts.isSpreadElement(parent);
  };
  const visit = (node: ts.Node): boolean => {
    if (ts.isTypeNode(node)) return false;
    if (ts.isExpression(node) && isUsed(node) && isNarrowed(node)) return true;
    return ts.forEachChild(node, (child) => !isGuarded(node, child) && visit(child)) ?? false;
  };
  return visit(argument);
}

/** Is `callee` this package's `old`, under whatever name the file imports it? */
function isOld(ctx: MacroContext, callee: ts.Expression): boolean {
  const target = declaredExportOf(ctx.typeChecker, ts.getOriginalNode(callee) as ts.Expression);
  return target?.module === oldMacro.module && target?.name === oldMacro.name;
}

/**
 * Generate variable declarations for old() captures.
 * These are placed at the top of the function body, before any mutations.
 */
export function generateOldCaptureStatements(
  ctx: MacroContext,
  captures: OldCapture[]
): ts.Statement[] {
  return captures.map((capture) =>
    ctx.factory.createVariableStatement(
      undefined,
      ctx.factory.createVariableDeclarationList(
        [
          ctx.factory.createVariableDeclaration(
            capture.variableName,
            undefined,
            undefined,
            capture.expression
          ),
        ],
        ts.NodeFlags.Const
      )
    )
  );
}

/**
 * The old() expression macro itself.
 * When encountered outside of ensures()/@contract context, it's an identity.
 * The real transformation happens in extractOldCaptures().
 */
export const oldMacro = defineExpressionMacro({
  name: "old",
  module: "@typesugar/contracts",
  description: "Capture the pre-call value of an expression for use in postconditions.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    // old() is only meaningful inside an `ensures:` block of a function that is
    // (explicitly or implicitly) under @contract. In that case the @contract
    // attribute macro rewrites old(expr) into a hoisted pre-state snapshot
    // BEFORE the transformer ever descends to this call, so reaching this
    // expander means old() was used somewhere it cannot capture pre-state
    // (e.g. a standalone `ensures(old(x))` expression call). Report it rather
    // than silently returning the current value, which would make valid
    // postconditions throw.
    ctx.reportError(
      callExpr,
      "old() can only be used inside an `ensures:` block of an @contract function. " +
        "Use the requires:/ensures: block form (see the Design by Contract guide); " +
        "old() is not supported in a standalone ensures(...) call."
    );
    // Fall back to identity so downstream emit still produces valid code.
    return args.length >= 1 ? args[0] : callExpr;
  },
});

globalRegistry.register(oldMacro);
