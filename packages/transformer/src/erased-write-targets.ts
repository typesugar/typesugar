/**
 * Erased write targets, for TypeScript's own JavaScript emit (PEP-060 item 3
 * W2).
 *
 * `q.value++` expands to `(q as unknown as number)++`. TypeScript's later
 * transforms look for an identifier or a private field there and miss one
 * inside an assertion: the CommonJS transform leaves out `exports.q = …` for
 * `export { q }`, and below ES2022 `this.#q` becomes
 * `__classPrivateFieldGet(…)++`, which doesn't parse. Any TypeScript code with
 * such an assertion has both faults. So the tree that goes on to the emit has
 * the bare target; the printed expansion keeps the assertion, which its type
 * check needs.
 */

import * as ts from "typescript";
import { isErasureAssertion, skipErasureAssertions } from "@typesugar/core";

/** A `before` transformer: put it after the macro transformer and the capture of its printed text. */
export function bareErasedWriteTargets(): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (sourceFile) => {
    if (!hasErasedTarget(sourceFile)) return sourceFile;
    const { factory } = context;
    const visit = (node: ts.Node): ts.Node => {
      const n = ts.visitEachChild(node, visit, context);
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
      return n;
    };
    /** `target` without the assertion; a pattern's, without those of its parts. */
    const bare = (target: ts.Expression): ts.Expression => {
      if (isErased(target)) return skipErasureAssertions(target);
      if (ts.isArrayLiteralExpression(target)) {
        return factory.updateArrayLiteralExpression(target, target.elements.map(bare));
      }
      if (ts.isSpreadElement(target)) {
        return factory.updateSpreadElement(target, bare(target.expression));
      }
      if (ts.isObjectLiteralExpression(target)) {
        return factory.updateObjectLiteralExpression(
          target,
          target.properties.map((p) =>
            ts.isPropertyAssignment(p)
              ? factory.updatePropertyAssignment(p, p.name, bare(p.initializer))
              : ts.isSpreadAssignment(p)
                ? factory.updateSpreadAssignment(p, bare(p.expression))
                : p
          )
        );
      }
      return target;
    };
    return ts.visitEachChild(sourceFile, visit, context);
  };
}

function isAssignment(n: ts.BinaryExpression): boolean {
  const op = n.operatorToken.kind;
  return op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
}

function isUpdate(n: ts.PrefixUnaryExpression): boolean {
  return n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken;
}

function isErased(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e) && !isErasureAssertion(e)) e = e.expression;
  return isErasureAssertion(e);
}

/** Most files have none, and aren't rebuilt. */
function hasErasedTarget(sourceFile: ts.SourceFile): boolean {
  const stack: ts.Node[] = [sourceFile];
  const inTarget = (e: ts.Expression): boolean =>
    isErased(e) ||
    (ts.isArrayLiteralExpression(e) && e.elements.some(inTarget)) ||
    (ts.isSpreadElement(e) && inTarget(e.expression)) ||
    (ts.isObjectLiteralExpression(e) &&
      e.properties.some((p) =>
        ts.isPropertyAssignment(p)
          ? inTarget(p.initializer)
          : ts.isSpreadAssignment(p) && inTarget(p.expression)
      ));
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (
      (ts.isBinaryExpression(n) && isAssignment(n) && inTarget(n.left)) ||
      ((ts.isPostfixUnaryExpression(n) || (ts.isPrefixUnaryExpression(n) && isUpdate(n))) &&
        inTarget(n.operand))
    ) {
      return true;
    }
    ts.forEachChild(n, (c) => void stack.push(c));
  }
  return false;
}
