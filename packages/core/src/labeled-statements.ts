/**
 * The labeled statements of a function body, at any depth.
 *
 * A trigger label (`assert:`) can be written inside an `if` or a loop, not
 * only at the top of the body. Statements of a nested function or class are
 * that function's own and are left out.
 */

import * as ts from "typescript";

/** Every labeled statement in `body`, outermost first, nested functions excluded. */
export function* labeledStatementsIn(body: ts.Node): Generator<ts.LabeledStatement> {
  const children: ts.Node[] = [];
  ts.forEachChild(body, (child) => void children.push(child));
  for (const child of children) {
    if (ts.isLabeledStatement(child)) yield child;
    if (holdsStatements(child)) yield* labeledStatementsIn(child);
  }
}

/** Can a statement of the same function be inside `node`? (Expressions hold none.) */
function holdsStatements(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isIfStatement(node) ||
    ts.isIterationStatement(node, /* lookInLabeledStatements */ false) ||
    ts.isSwitchStatement(node) ||
    ts.isCaseBlock(node) ||
    ts.isCaseOrDefaultClause(node) ||
    ts.isTryStatement(node) ||
    ts.isCatchClause(node) ||
    ts.isLabeledStatement(node) ||
    ts.isWithStatement(node)
  );
}
