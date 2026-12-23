/**
 * How long a fact about a variable lasts inside a function (PEP-069 Wave 3,
 * BUILD-TIME ONLY).
 *
 * Variables are told apart by symbol, so a shadowing `n` is another variable.
 * Every doubt gives "no facts": a wrong "it lasts" removes a check that can fail.
 */

import * as ts from "typescript";
import { assignmentTargets } from "@typesugar/core";

/**
 * - `fixed`: a `const`, or a parameter nothing assigns. A fact lasts as long as
 *   the variable does.
 * - `local`: a `let`, `var` or assigned parameter of this function, which no
 *   nested function assigns. A fact lasts until the next assignment.
 */
export type Lasting = "fixed" | "local";

/** The symbol an identifier in the source denotes, imports followed. */
export function variableOf(checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined {
  const symbol =
    ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

export class FunctionVariables {
  private readonly assigned = new Set<ts.Symbol>();
  private readonly assignedElsewhere = new Set<ts.Symbol>();
  private readonly cache = new Map<ts.Symbol, Lasting | undefined>();

  private constructor(
    private readonly checker: ts.TypeChecker,
    private readonly fn: ts.SignatureDeclaration
  ) {}

  /** Undefined when anything may assign anything: a direct `eval`, or `arguments`. */
  static of(checker: ts.TypeChecker, fn: ts.SignatureDeclaration): FunctionVariables | undefined {
    const variables = new FunctionVariables(checker, fn);
    return variables.readAssignments() ? variables : undefined;
  }

  private readAssignments(): boolean {
    let known = true;
    const visit = (node: ts.Node, nested: boolean): void => {
      if (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments")) {
        known = false;
      }
      for (const target of assignmentTargets(node)) {
        if (!ts.isIdentifier(target)) continue; // `o.p = v` assigns no variable
        const symbol = variableOf(this.checker, target);
        if (symbol) (nested ? this.assignedElsewhere : this.assigned).add(symbol);
      }
      // A class's static blocks and field initializers run at other times too.
      const inside = nested || ts.isFunctionLike(node) || ts.isClassLike(node);
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    ts.forEachChild(this.fn, (child) => visit(child, false));
    return known;
  }

  /** How long a fact about `variable` lasts; undefined when it may have none. */
  lasting(variable: ts.Symbol): Lasting | undefined {
    if (!this.cache.has(variable)) this.cache.set(variable, this.read(variable));
    return this.cache.get(variable);
  }

  private read(variable: ts.Symbol): Lasting | undefined {
    // Two declarations: `var x` again, or a parameter and a function of one name.
    if (variable.declarations?.length !== 1) return undefined;
    const [declaration] = variable.declarations;
    const root = ts.isBindingElement(declaration)
      ? ts.walkUpBindingElementsAndPatterns(declaration)
      : declaration;
    if (ts.isVariableDeclaration(root) && ts.isVariableDeclarationList(root.parent)) {
      const how = ts.getCombinedNodeFlags(root) & ts.NodeFlags.BlockScoped;
      if (how === ts.NodeFlags.Const) return "fixed";
      if (how & ts.NodeFlags.Using) return undefined;
      return this.declares(root) && !this.assignedElsewhere.has(variable) ? "local" : undefined;
    }
    if (ts.isParameter(root) && root.parent === this.fn) {
      if (this.assignedElsewhere.has(variable)) return undefined;
      return this.assigned.has(variable) ? "local" : "fixed";
    }
    return undefined;
  }

  /** Is `declaration` one of this function's own, not an outer or a nested one's? */
  private declares(declaration: ts.Node): boolean {
    let node: ts.Node | undefined = declaration.parent;
    while (node && !ts.isFunctionLike(node) && !ts.isClassLike(node)) node = node.parent;
    return node === this.fn;
  }
}
