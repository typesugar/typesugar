/**
 * `requires:` is checked when the function is called and `ensures:` once it has
 * a result, wherever in the body they are written. Neither has the function's
 * own variables: the checks of `requires:` run above their declarations, and
 * those of `ensures:` outside the function that the body becomes. A condition
 * that reads one threw a ReferenceError at every call, or, where a variable
 * outside the function has the same name, compared with that one.
 *
 * Variables are told by the declaration a name resolves to (CLAUDE.md
 * "Deciding what a type is"), all of it source the user wrote.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import type { ContractBlockDiagnostic } from "./predicate.js";

const WHEN = {
  requires: {
    runs: "when the function is called, before its own statements run",
    instead: "Write the condition with the parameters",
  },
  ensures: {
    runs: "once the function has its result, outside its own statements",
    instead: "Write the condition with the parameters and the result",
  },
} as const;

/** A variable of the function that a condition reads. */
interface OwnRead {
  /** Where the condition reads it, or calls the function that does. */
  at: ts.Identifier;
  name: string;
  /** The function declared in the body that reads it, if the condition itself doesn't. */
  through?: string;
}

/**
 * Report each variable declared in the body of `fn` that `condition` reads.
 * `result` is the name that stands for the function's result in it. Returns
 * whether there are none: only then does the condition mean anything to a prover
 * or a caller.
 */
export function checkReadsNoOwnVariable(
  program: ts.Program,
  fn: ts.FunctionLikeDeclaration,
  label: keyof typeof WHEN,
  condition: ts.Expression,
  onDiagnostic: ContractBlockDiagnostic,
  result?: string
): boolean {
  if (!fn.body || isSyntheticNode(fn)) return true;
  const reported = new Set<string>();
  for (const { at, name, through } of ownReads(program, fn.body, condition, result)) {
    if (reported.has(name)) continue;
    reported.add(name);
    const { runs, instead } = WHEN[label];
    onDiagnostic(
      at,
      `\`${label}:\` is checked ${runs}, so it can't read \`${name}\`, which the function ` +
        `declares${through ? ` (\`${through}\` reads it)` : ""}. ${instead}, or check it after ` +
        `\`${name}\` is declared, with \`assert:\`.`,
      "error"
    );
  }
  return reported.size === 0;
}

function ownReads(
  program: ts.Program,
  body: ts.Node,
  condition: ts.Node,
  result: string | undefined
): OwnRead[] {
  const checker = program.getTypeChecker();
  const found: OwnRead[] = [];
  const helpers = new Set<ts.Node>();

  /** The names read in `node`, a part of `scope`, whose own declarations don't count. */
  const visit = (node: ts.Node, scope: ts.Node, via?: ts.Identifier): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && !isSyntheticNode(node)) {
      if (via || node.text !== result) read(node, scope, via);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, scope, via));
  };

  const read = (name: ts.Identifier, scope: ts.Node, via?: ts.Identifier): void => {
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    const kinds = ts.SymbolFlags.Variable | ts.SymbolFlags.Class | ts.SymbolFlags.Enum;
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !isWithin(declaration, body) || isWithin(declaration, scope)) return;
    if (ts.isFunctionDeclaration(declaration)) {
      // Hoisted, so it can be called; but its body may read a variable that isn't there yet.
      if (helpers.has(declaration)) return;
      helpers.add(declaration);
      visit(declaration, declaration, via ?? name);
    } else if (symbol.flags & kinds) {
      found.push({ at: via ?? name, name: name.text, through: via?.text });
    }
  };

  // What the contract block declares itself: the parameter of `ensures: (r) => …`, or of a callback.
  let block = condition;
  while (block.parent && block.parent !== body) block = block.parent;
  visit(condition, block);
  return found;
}

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  return ts.findAncestor(node, (n) => n === ancestor) !== undefined;
}
