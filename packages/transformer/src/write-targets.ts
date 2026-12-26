/**
 * Write targets, and other places whose syntax TypeScript's own JavaScript emit
 * looks at (PEP-060 item 3 W2).
 *
 * `q.value++` is `q++` with a node around `q` that says what was erased
 * (core's erased-expression.ts), and a user can write `(q as any)++`.
 * TypeScript's later transforms look for an identifier or a private field
 * there and miss one inside such a node: the CommonJS transform leaves out
 * `exports.q = …` for `export { q }`, and below ES2022 `this.#q` becomes
 * `__classPrivateFieldGet(…)++`, which doesn't parse. So every target loses
 * the assertions and erasures around it, which mean nothing at run time.
 *
 * Below the target that has the syntax, it also looks for an optional chain
 * under `delete` and in a call's parentheses (`(q?.b.m)?.()`), and for a
 * literal in a class member's computed name. Those lose the erasures around
 * them, and keep their parentheses.
 *
 * An exported variable keeps the name of the function or class it is set to (`exports.f = f;`) only if
 * that is the whole initializer, so there too the erasures around it go.
 *
 * It also writes an inlined `-a` in `f(a) ** b`, and an `in` at the start of a `for`, without the
 * parentheses they need there; the tree gets those too (core's code-printer.ts).
 */

import * as ts from "typescript";
import { withParentheses } from "@typesugar/core";

/**
 * A `before` transformer, for every host that emits JavaScript with
 * TypeScript: after the macro transformer and the capture of its printed
 * text, or over that text alone (`transpileExpanded`).
 */
export function bareWriteTargets(): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (sourceFile) => {
    const path = pathsToAssertedTargets(sourceFile);
    if (path.size === 0) return sourceFile;
    const { factory } = context;
    // Only the nodes on the way to a target: an expression elsewhere can be
    // thousands of levels deep.
    const visit = (node: ts.Node): ts.Node => {
      if (!path.has(node)) return node;
      const n = withParentheses(ts.visitEachChild(node, visit, context));
      if (ts.isBinaryExpression(n) && isAssignment(n)) {
        return factory.updateBinaryExpression(n, bare(n.left), n.operatorToken, n.right);
      }
      if (ts.isPrefixUnaryExpression(n) && isUpdate(n)) {
        return factory.updatePrefixUnaryExpression(n, bare(n.operand) as ts.UnaryExpression);
      }
      if (ts.isPostfixUnaryExpression(n)) {
        return factory.updatePostfixUnaryExpression(
          n,
          bare(n.operand) as ts.LeftHandSideExpression
        );
      }
      if (ts.isDeleteExpression(n)) {
        return factory.updateDeleteExpression(n, unerased(n.expression) as ts.UnaryExpression);
      }
      if (ts.isComputedPropertyName(n)) {
        return factory.updateComputedPropertyName(n, unerased(n.expression));
      }
      if (ts.isVariableDeclaration(n) && n.initializer) {
        const { name, exclamationToken, type } = n;
        const value = namedByVariable(n) ?? n.initializer;
        return factory.updateVariableDeclaration(n, name, exclamationToken, type, value);
      }
      if (ts.isCallExpression(n)) {
        const callee = unerased(n.expression) as ts.LeftHandSideExpression;
        return ts.isCallChain(n)
          ? factory.updateCallChain(n, callee, n.questionDotToken, n.typeArguments, n.arguments)
          : factory.updateCallExpression(n, callee, n.typeArguments, n.arguments);
      }
      // `for await` is made into an assignment below ES2018, `for…of` below ES2015.
      if (ts.isForOfStatement(n) && ts.isExpression(n.initializer)) {
        return factory.updateForOfStatement(
          n,
          n.awaitModifier,
          bare(n.initializer),
          n.expression,
          n.statement
        );
      }
      return n;
    };
    /** `target` without its assertions; a pattern, without those of its parts. */
    const bare = (target: ts.Expression): ts.Expression => {
      const inner = withoutAssertions(target);
      if (ts.isArrayLiteralExpression(inner)) {
        return factory.updateArrayLiteralExpression(inner, inner.elements.map(bare));
      }
      if (ts.isSpreadElement(inner)) {
        return factory.updateSpreadElement(inner, bare(inner.expression));
      }
      if (ts.isObjectLiteralExpression(inner)) {
        return factory.updateObjectLiteralExpression(
          inner,
          inner.properties.map((p) =>
            ts.isPropertyAssignment(p)
              ? factory.updatePropertyAssignment(p, p.name, bare(p.initializer))
              : ts.isSpreadAssignment(p)
                ? factory.updateSpreadAssignment(p, bare(p.expression))
                : p
          )
        );
      }
      return inner;
    };
    /** `e` without the erasures around it; its parentheses stay. */
    const unerased = (e: ts.Expression): ts.Expression => {
      if (ts.isPartiallyEmittedExpression(e)) return unerased(e.expression);
      return ts.isParenthesizedExpression(e)
        ? factory.updateParenthesizedExpression(e, unerased(e.expression))
        : e;
    };
    return visit(sourceFile) as ts.SourceFile;
  };
}

function isAssignment(n: ts.BinaryExpression): boolean {
  const op = n.operatorToken.kind;
  return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
}

function isUpdate(n: ts.PrefixUnaryExpression): boolean {
  return n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken;
}

/** `((q as unknown as number))` → `q`; `(q)`, with nothing to drop, as it is. */
function withoutAssertions(e: ts.Expression): ts.Expression {
  let inner = e;
  let asserted = false;
  for (;;) {
    if (
      ts.isAsExpression(inner) ||
      ts.isSatisfiesExpression(inner) ||
      ts.isNonNullExpression(inner) ||
      ts.isTypeAssertionExpression(inner) ||
      ts.isPartiallyEmittedExpression(inner)
    ) {
      asserted = true;
    } else if (!ts.isParenthesizedExpression(inner)) {
      return asserted ? inner : e;
    }
    inner = inner.expression;
  }
}

function writeTargetOf(n: ts.Node): ts.Expression | undefined {
  if (ts.isBinaryExpression(n)) return isAssignment(n) ? n.left : undefined;
  if (ts.isPrefixUnaryExpression(n)) return isUpdate(n) ? n.operand : undefined;
  if (ts.isPostfixUnaryExpression(n)) return n.operand;
  if (ts.isForOfStatement(n) && ts.isExpression(n.initializer)) return n.initializer;
  return undefined;
}

/** Is there an assertion around `e`, or a part of the pattern `e`? */
function isAsserted(e: ts.Expression): boolean {
  if (withoutAssertions(e) !== e) return true;
  if (ts.isArrayLiteralExpression(e)) return e.elements.some(isAsserted);
  if (ts.isSpreadElement(e)) return isAsserted(e.expression);
  return (
    ts.isObjectLiteralExpression(e) &&
    e.properties.some((p) =>
      ts.isPropertyAssignment(p)
        ? isAsserted(p.initializer)
        : ts.isSpreadAssignment(p) && isAsserted(p.expression)
    )
  );
}

/** Is `e`, where TypeScript looks at the syntax, inside an erasure? */
function isHidden(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isPartiallyEmittedExpression(e);
}

/** The function or class that `declaration` sets its variable to, without what is around it. */
function namedByVariable({ initializer }: ts.VariableDeclaration): ts.Expression | undefined {
  let value = initializer;
  while (value && (ts.isPartiallyEmittedExpression(value) || ts.isParenthesizedExpression(value))) {
    value = value.expression;
  }
  const isNamed =
    value &&
    (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isClassExpression(value));
  return isNamed ? value : undefined;
}

function syntaxOf(n: ts.Node): ts.Expression | undefined {
  if (ts.isDeleteExpression(n) || ts.isComputedPropertyName(n)) return n.expression;
  // `(q?.b.m)?.()` and `(q?.b.m)()` call it with `q?.b` as `this`.
  if (ts.isCallExpression(n) && ts.isParenthesizedExpression(n.expression)) return n.expression;
  if (ts.isVariableDeclaration(n) && namedByVariable(n)) return n.initializer;
  return undefined;
}

/** The writes with an assertion around their target, the other places, and every node around them. */
function pathsToAssertedTargets(sourceFile: ts.SourceFile): Set<ts.Node> {
  const path = new Set<ts.Node>();
  // Iterative, with the nodes around the current one: a generated tree has no
  // parent links.
  const around: ts.Node[] = [];
  const stack: Array<ts.Node | "leave"> = [sourceFile];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n === "leave") {
      around.pop();
      continue;
    }
    around.push(n);
    stack.push("leave");
    const target = writeTargetOf(n);
    const syntax = syntaxOf(n);
    if (
      (target && isAsserted(target)) ||
      (syntax && isHidden(syntax)) ||
      withParentheses(n) !== n
    ) {
      for (let i = around.length - 1; i >= 0 && !path.has(around[i]); i--) path.add(around[i]);
    }
    ts.forEachChild(n, (c) => void stack.push(c));
  }
  return path;
}
