/**
 * TS9231: a name in a `match()` chain's pattern that is also a constant's
 * (PEP-070 D8). `.case(FOO)` binds a new `FOO` and matches every value, where
 * `case FOO:` of a `switch` compares with the constant.
 */

import * as ts from "typescript";
import {
  isSyntheticNode,
  printFixNode,
  TS9231,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import type { CaseArm } from "./match.js";

const f = ts.factory;

/** Warn about each name in `bound`, the ones the arm's pattern binds, that is a constant's. */
export function warnConstantNames(
  ctx: MacroContext,
  arm: CaseArm,
  bound: readonly ts.Identifier[],
  taken: ReadonlySet<string>
): void {
  const constants = bound.filter((id) => isLiteralConst(ctx.typeChecker, id));
  if (constants.length === 0) return;
  const written = comparison(arm, constants, taken);
  constants.forEach((id, i) =>
    ctx
      .diagnostic(TS9231)
      .at(id)
      .withArgs({ name: id.text })
      .help(
        `To compare with ${id.text}, name the value and test it in a guard: ` +
          (written && written.arm.length <= MAX_SHOWN
            ? written.arm
            : `.case(v).if(v === ${id.text})`)
      )
      // It rewrites the whole arm, so it is offered once.
      .fix(i === 0 ? written?.fix : undefined)
      .emit()
  );
}

/** Longer than this, an arm is shown as an example of the form instead. */
const MAX_SHOWN = 100;

/**
 * Is `id` the name of a `const` that holds one literal value? Read from the
 * declaration the name resolves to in scope (through an import too), and that
 * declaration's type: `const n: "a" | "b"` narrowed to `"a"` is no constant.
 */
function isLiteralConst(checker: ts.TypeChecker, id: ts.Identifier): boolean {
  if (isSyntheticNode(id)) return false;
  let symbol = checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  if (
    !symbol ||
    !declaration ||
    !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) ||
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const
  ) {
    return false;
  }
  if (checker.getTypeOfSymbol(symbol).flags & ts.TypeFlags.Unit) return true;
  return ts.isVariableDeclaration(declaration) && isLiteral(declaration.initializer);
}

/** A literal as written, which `const MAX: number = 10` holds and its type doesn't say. */
function isLiteral(e: ts.Expression | undefined): boolean {
  if (!e) return false;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) {
    return isLiteral(e.expression);
  }
  return (
    ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isPrefixUnaryExpression(e) && ts.isNumericLiteral(e.operand))
  );
}

/**
 * The arm with a new name for each constant and a guard that compares them:
 * `.case({ kind: FOO }).if(ok)` becomes `.case({ kind: v }).if(v === FOO && ok)`.
 * Not a safe fix: the arm matched every value, and then it doesn't. Undefined
 * for an arm that isn't written in the file.
 */
function comparison(
  arm: CaseArm,
  constants: readonly ts.Identifier[],
  taken: ReadonlySet<string>
): { arm: string; fix: DiagnosticFix } | undefined {
  const { pattern, guard } = arm;
  const caseCall = pattern.parent;
  const last = guard ? guard.parent : caseCall;
  if (
    [pattern, caseCall, last, ...(guard ? [guard] : [])].some((n) => !n || isSyntheticNode(n)) ||
    !ts.isCallExpression(caseCall) ||
    !ts.isPropertyAccessExpression(caseCall.expression)
  ) {
    return undefined;
  }
  const sf = pattern.getSourceFile();
  const used = new Set(taken);
  const names = constants.map(() => {
    let name = "v";
    for (let n = 2; used.has(name); n++) name = `v${n}`;
    used.add(name);
    return name;
  });
  const test = constants
    .map(
      (id, i): ts.Expression =>
        f.createStrictEquality(f.createIdentifier(names[i]), f.createIdentifier(id.text))
    )
    .reduce((a, b) => f.createLogicalAnd(a, b));
  const printed = printFixNode(test, sf);
  const edit = (start: number, end: number, newText: string): FixEdit => ({
    file: sf.fileName,
    start,
    end,
    newText,
  });
  const edits = constants.map((id, i) => edit(id.getStart(sf), id.end, names[i]));
  if (!guard) {
    edits.push(edit(caseCall.end, caseCall.end, `.if(${printed})`));
  } else {
    // The factory puts parentheses round an operand of `&&` that needs them.
    const and = f.createLogicalAnd(test, guard);
    const wrap = ts.isBinaryExpression(and) && and.right !== guard;
    const start = guard.getStart(sf);
    edits.push(edit(start, start, `${printed} && ${wrap ? "(" : ""}`));
    if (wrap) edits.push(edit(guard.end, guard.end, ")"));
  }

  const from = caseCall.expression.name.getStart(sf);
  let text = sf.text.slice(from, last.end);
  for (const e of [...edits].reverse()) {
    text = text.slice(0, e.start - from) + e.newText + text.slice(e.end - from);
  }
  return {
    arm: `.${text.replace(/\s+/g, " ")}`,
    fix: {
      id: "compare-with-constant",
      description: `Compare with ${constants.map((c) => c.text).join(", ")} in a guard`,
      preferred: true,
      safe: false,
      edits,
    },
  };
}
