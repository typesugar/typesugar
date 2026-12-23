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

/** A name that a pattern binds, and the types of the value there (a union's members), if known. */
interface BoundName {
  id: ts.Identifier;
  types: readonly ts.Type[] | undefined;
}

/** A constant's name in a pattern, and the literal to write for it where that is better. */
interface ConstantName {
  id: ts.Identifier;
  literal: ts.Expression | undefined;
}

/**
 * Warn about each name that the arm's pattern binds and that is a constant's.
 * `binds` says which names bind, and `taken` are the names in the match. Not
 * where the name is meant to bind: the value can't equal the constant, or the
 * arm's own guard reads it.
 */
export function warnConstantNames(
  ctx: MacroContext,
  arm: CaseArm,
  options: {
    scrutineeType: ts.Type | undefined;
    hasElse: boolean;
    binds: (id: ts.Identifier) => boolean;
    taken: ReadonlySet<string>;
  }
): void {
  const checker = ctx.typeChecker;
  const constants = namesInValuePosition(
    checker,
    arm.pattern,
    membersOf(checker, options.scrutineeType)
  ).flatMap(({ id, types }): ConstantName[] => {
    if (!options.binds(id)) return [];
    const symbol = literalConst(checker, id);
    if (!symbol || (arm.guard && reads(checker, arm.guard, symbol))) return [];
    const type = checker.getTypeOfSymbol(symbol);
    if (types && !types.some((t) => overlap(checker, t, type))) return [];
    // A guarded arm covers no value of a closed set, so a match that lists them needs the literal.
    const closed = types?.every((t) => (t.flags & ONE_VALUE) !== 0);
    return [{ id, literal: closed ? literalOf(checker, type) : undefined }];
  });
  if (constants.length === 0) return;
  const written = comparison(checker, arm, constants, options.taken);
  constants.forEach(({ id, literal }, i) => {
    const how = literal ? "write its value: " : "name the value and test it in a guard: ";
    const example = literal
      ? `.case(${printFixNode(literal, ctx.sourceFile)})`
      : `.case(v).if(v === ${id.text})`;
    // An arm of several lines may have comments, which don't fit on one.
    const isShort = written && written.arm.length <= MAX_SHOWN && !/[\r\n]/.test(written.arm);
    ctx
      .diagnostic(TS9231)
      .at(id)
      .withArgs({ name: id.text })
      .help(
        `To compare with ${id.text}, ${how}${isShort ? written.arm : example}` +
          (literal || options.hasElse ? "" : ". If no other arm takes the rest, add .else()")
      )
      // It rewrites the whole arm, so it is offered once.
      .fix(i === 0 ? written?.fix : undefined)
      .emit();
  });
}

/** Longer than this, an arm is shown as an example of the form instead. */
const MAX_SHOWN = 100;

/** The names in `node` that are written as a value: not `{ name }`, and not `...name`. */
function namesInValuePosition(
  checker: ts.TypeChecker,
  node: ts.Expression,
  types: readonly ts.Type[] | undefined
): BoundName[] {
  if (ts.isIdentifier(node)) return [{ id: node, types }];
  const inside = (n: ts.Expression, key?: string) =>
    namesInValuePosition(
      checker,
      n,
      key === undefined ? undefined : fieldTypes(checker, types, key)
    );
  if (ts.isArrayLiteralExpression(node)) {
    const rest = node.elements.findIndex(ts.isSpreadElement);
    return node.elements.flatMap((e, i) => {
      if (!ts.isSpreadElement(e)) return inside(e, rest < 0 || i < rest ? String(i) : undefined);
      return ts.isIdentifier(e.expression) ? [] : inside(e.expression);
    });
  }
  if (ts.isCallExpression(node)) return node.arguments.flatMap((a) => inside(a));
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties.flatMap((p) => {
    if (!ts.isPropertyAssignment(p)) return [];
    const { name } = p;
    return inside(
      p.initializer,
      ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined
    );
  });
}

/** The members of `type`, or undefined when it says nothing about the value. */
function membersOf(
  checker: ts.TypeChecker,
  type: ts.Type | undefined
): readonly ts.Type[] | undefined {
  const known = type && (checker.getBaseConstraintOfType(type) ?? type);
  if (!known || known.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  return known.isUnion() ? known.types : [known];
}

/** The types that field (or element) `key` has in those of `types` that have one. */
function fieldTypes(
  checker: ts.TypeChecker,
  types: readonly ts.Type[] | undefined,
  key: string
): readonly ts.Type[] | undefined {
  const isIndex = /^\d+$/.test(key);
  const fields = (types ?? []).flatMap((t) => {
    const field = checker.getPropertyOfType(t, key);
    if (field) return [membersOf(checker, checker.getTypeOfSymbol(field))];
    const element = isIndex ? checker.getIndexTypeOfType(t, ts.IndexKind.Number) : undefined;
    return element ? [membersOf(checker, element)] : [];
  });
  const known = fields.filter((m) => m !== undefined);
  return known.length > 0 && known.length === fields.length ? known.flat() : undefined;
}

/** Can a value of one type equal one of the other (TS2367 otherwise)? */
function overlap(checker: ts.TypeChecker, a: ts.Type, b: ts.Type): boolean {
  return checker.isTypeAssignableTo(a, b) || checker.isTypeAssignableTo(b, a);
}

/** Does `node` read the variable `symbol`? */
function reads(checker: ts.TypeChecker, node: ts.Node, symbol: ts.Symbol): boolean {
  if (isSyntheticNode(node)) return false;
  if (ts.isIdentifier(node)) return resolved(checker, node) === symbol;
  return ts.forEachChild(node, (c) => reads(checker, c, symbol)) === true;
}

/** What `id` names, through an import. */
function resolved(checker: ts.TypeChecker, id: ts.Identifier): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(id);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** Types with one value. */
const ONE_VALUE =
  ts.TypeFlags.Literal | ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.Null | ts.TypeFlags.Undefined;

/**
 * The `const` that `id` names, when it holds one literal value. Read from the
 * declaration the name resolves to in scope (through an import too), and that
 * declaration's type: `const n: "a" | "b"` narrowed to `"a"` is no constant.
 * Nor is a `const` in its own initializer, which has no value yet.
 */
function literalConst(checker: ts.TypeChecker, id: ts.Identifier): ts.Symbol | undefined {
  if (isSyntheticNode(id)) return undefined;
  const symbol = resolved(checker, id);
  const declaration = symbol?.valueDeclaration;
  if (
    !symbol ||
    !declaration ||
    !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) ||
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    ts.findAncestor(id, (n) => n === declaration)
  ) {
    return undefined;
  }
  const isConstant =
    (checker.getTypeOfSymbol(symbol).flags & ONE_VALUE) !== 0 ||
    (ts.isVariableDeclaration(declaration) && isLiteral(declaration.initializer));
  return isConstant ? symbol : undefined;
}

/** A literal as written, which `const MAX: number = 10` holds and its type doesn't say. */
function isLiteral(e: ts.Expression | undefined): boolean {
  if (!e) return false;
  if (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    return isLiteral(e.expression);
  }
  if (ts.isPrefixUnaryExpression(e)) {
    return ts.isNumericLiteral(e.operand) || ts.isBigIntLiteral(e.operand);
  }
  return (
    ts.isStringLiteralLike(e) ||
    ts.isNumericLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  );
}

/** The literal whose type is `type`; undefined for a type with no literal, such as an enum member. */
function literalOf(checker: ts.TypeChecker, type: ts.Type): ts.Expression | undefined {
  const node = checker.typeToTypeNode(type, undefined, ts.NodeBuilderFlags.NoTruncation);
  return node && ts.isLiteralTypeNode(node) ? node.literal : undefined;
}

/**
 * The arm that compares: with a new name for each constant and a guard, or with
 * the literal. `.case({ kind: FOO }).if(ok)` becomes
 * `.case({ kind: v }).if(v === FOO && ok)`. Not a safe fix: the arm matched
 * every value, and then it doesn't. Undefined for an arm that isn't written in
 * the file.
 */
function comparison(
  checker: ts.TypeChecker,
  arm: CaseArm,
  constants: readonly ConstantName[],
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
  const isFree = (name: string) =>
    !used.has(name) && !checker.resolveName(name, pattern, ts.SymbolFlags.Value, true);
  const written = constants.map(({ id, literal }) => {
    if (literal) return { id, text: printFixNode(literal, sf), test: undefined };
    let text = "v";
    for (let n = 2; !isFree(text); n++) text = `v${n}`;
    used.add(text);
    const test = f.createStrictEquality(f.createIdentifier(text), f.createIdentifier(id.text));
    return { id, text, test };
  });
  const edit = (start: number, end: number, newText: string): FixEdit => ({
    file: sf.fileName,
    start,
    end,
    newText,
  });
  const edits = written.map(({ id, text }) => edit(id.getStart(sf), id.end, text));
  const tests = written.flatMap((w): ts.Expression[] => (w.test ? [w.test] : []));
  if (tests.length > 0) {
    const test = tests.reduce((a, b) => f.createLogicalAnd(a, b));
    const printed = printFixNode(test, sf);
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
  }

  const from = caseCall.expression.name.getStart(sf);
  let text = sf.text.slice(from, last.end);
  for (const e of [...edits].reverse()) {
    text = text.slice(0, e.start - from) + e.newText + text.slice(e.end - from);
  }
  return {
    arm: `.${text}`,
    fix: {
      id: "compare-with-constant",
      description: `Compare with ${constants.map((c) => c.id.text).join(", ")}`,
      preferred: true,
      safe: false,
      edits,
    },
  };
}
