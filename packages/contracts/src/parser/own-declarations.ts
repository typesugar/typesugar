/**
 * `requires:` is checked when the function is called and `ensures:` once it has
 * a result, wherever in the body they are written. Neither has what the function
 * itself declares: the checks of `requires:` run above the declarations, and
 * those of `ensures:` outside the function that the body becomes, which puts
 * the function's own functions out of reach of both. A condition that uses one
 * threw a ReferenceError at every call, or, where something outside the function
 * has the same name, used that.
 *
 * Told by the declaration a name resolves to (CLAUDE.md "Deciding what a type
 * is"), all of it source the user wrote.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import type { ContractBlockDiagnostic } from "./predicate.js";

const VARIABLE = {
  requires: {
    runs: "when the function is called, before its own statements run",
    instead: (name: string) =>
      `Write the condition with the parameters, or check it after \`${name}\` is declared, ` +
      `with \`assert:\`.`,
  },
  ensures: {
    runs: "once the function has its result, outside its own statements",
    instead: () =>
      `Write the condition with the parameters and the result, or check the value with ` +
      `\`assert:\` before the function returns it.`,
  },
} as const;

/**
 * Report each variable, function, class or enum declared in the body of its
 * function that `condition` uses. `result` is the name that stands for the
 * function's result in it. Returns whether there are none: only then does the
 * condition mean anything to a prover or a caller.
 */
export function checkUsesNothingOwn(
  program: ts.Program,
  label: keyof typeof VARIABLE,
  condition: ts.Expression,
  onDiagnostic: ContractBlockDiagnostic,
  result?: string
): boolean {
  const reported = new Set<string>();
  for (const { name, isVariable } of ownNames(program, condition, result)) {
    if (reported.has(name.text)) continue;
    reported.add(name.text);
    const own = `\`${name.text}\`, which the function declares`;
    const { runs, instead } = VARIABLE[label];
    onDiagnostic(
      name,
      isVariable
        ? `\`${label}:\` is checked ${runs}, so it can't use ${own}. ${instead(name.text)}`
        : `\`${label}:\` is checked outside the function's own statements, so it can't use ` +
            `${own}. Declare \`${name.text}\` outside the function.`,
      "error"
    );
  }
  return reported.size === 0;
}

function ownNames(
  program: ts.Program,
  condition: ts.Expression,
  result: string | undefined
): Array<{ name: ts.Identifier; isVariable: boolean }> {
  // From the condition, not from the function that is being expanded: `@invariant` may have
  // given that a new body, with the statements that the user wrote inside it.
  const block = ts.findAncestor(condition, ts.isLabeledStatement);
  const body = block && enclosingBody(block);
  if (!body) return []; // Made by a macro: it has no place in the program to resolve names from.
  const checker = program.getTypeChecker();
  const found: Array<{ name: ts.Identifier; isVariable: boolean }> = [];

  const visit = (node: ts.Node): void => {
    // `isOk<number>` is a type node to TypeScript, also where it is a value.
    if (ts.isExpressionWithTypeArguments(node)) return visit(node.expression);
    if (ts.isTypeNode(node)) return;
    if (!ts.isIdentifier(node)) return ts.forEachChild(node, visit);
    if (isSyntheticNode(node) || node.text === result) return;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    const kinds =
      ts.SymbolFlags.Variable |
      ts.SymbolFlags.Function |
      ts.SymbolFlags.Class |
      ts.SymbolFlags.Enum;
    // What the block declares itself is its own: the parameter of `ensures: (r) => …`, or of a callback.
    if (!declaration || !(symbol.flags & kinds) || isWithin(declaration, block)) return;
    if (isWithin(declaration, body)) {
      found.push({ name: node, isVariable: (symbol.flags & ts.SymbolFlags.Variable) !== 0 });
    }
  };
  visit(condition);
  return found;
}

/** The body of the function that `block` is a contract of. */
function enclosingBody(block: ts.LabeledStatement): ts.Node | undefined {
  const isBody = (n: ts.Node): boolean =>
    n.parent !== undefined &&
    ts.isFunctionLike(n.parent) &&
    "body" in n.parent &&
    n.parent.body === n;
  return ts.findAncestor(block, isBody);
}

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  return ts.findAncestor(node, (n) => n === ancestor) !== undefined;
}
