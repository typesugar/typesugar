/**
 * Write targets for TypeScript's own JavaScript emit (PEP-060 item 3 W2).
 *
 * `q.value++` expands to `(q as unknown as number)++`. TypeScript's later
 * transforms look for an identifier or a private field there and miss one
 * inside an assertion: the CommonJS transform leaves out `exports.q = …` for
 * `export { q }`, and below ES2022 `this.#q` becomes
 * `__classPrivateFieldGet(…)++`, which doesn't parse. Any TypeScript code with
 * such an assertion has both faults, so this goes by the syntax alone: every
 * target loses the assertions around it, which mean nothing at run time. The
 * printed expansion keeps them; its type check needs them.
 */

import * as ts from "typescript";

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
      ts.isTypeAssertionExpression(inner)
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

/** The writes with an assertion around their target, and every node around those. */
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
    if (target && isAsserted(target)) {
      for (let i = around.length - 1; i >= 0 && !path.has(around[i]); i--) path.add(around[i]);
    }
    ts.forEachChild(n, (c) => void stack.push(c));
  }
  return path;
}
