/**
 * TS9231: a name in a pattern that is also a constant's (PEP-070 D8). In a
 * `match()` chain, `.case(FOO)` binds a new `FOO` and matches every value, where
 * `case FOO:` of a `switch` compares with the constant. Inside a pattern both
 * bind: `.case({ kind: FOO })`, and `case { kind: FOO }:` of a `match: switch`.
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
import type { ExtractorDef } from "./match-extractors.js";

const f = ts.factory;

/** The types of a value: a union's members. Undefined when nothing is known of it. */
type Members = readonly ts.Type[] | undefined;

/** A name that a pattern binds, and what the value there can be. */
interface BoundName {
  id: ts.Identifier;
  types: Members;
}

/** A constant's name in a pattern, and what to write for it instead where that is better. */
interface ConstantName {
  id: ts.Identifier;
  literal: ts.Expression | undefined;
}

/** An arm: `.case(pattern).if(guard)`, or `case pattern && guard:` when it has a `clause`. */
interface Arm {
  pattern: ts.Expression;
  guard?: ts.Expression;
  clause?: ts.CaseClause;
}

/** How each kind of match compares with a value and with a constant, and what takes the rest. */
const CHAIN = {
  value: (literal: string) => `.case(${literal})`,
  guard: (name: string, constant: string) => `.case(${name}).if(${name} === ${constant})`,
  rest: ".else()",
};
const SWITCH: typeof CHAIN = {
  value: (literal) => `case { field: ${literal} }:`,
  guard: (name, constant) => `case { field: ${name} } && ${name} === ${constant}:`,
  rest: "a default: that doesn't throw",
};

interface MatchNames {
  /** Does this name bind, as a pattern? */
  binds: (id: ts.Identifier) => boolean;
  extractorFor: (name: ts.Identifier) => ExtractorDef | undefined;
  /** The names in the match. */
  taken: ReadonlySet<string>;
}

/**
 * Warn about each name that the arm's pattern binds and that is a constant's.
 * Not where the name is meant to bind: the value can't equal the constant, or
 * the arm's own guard reads it.
 */
export function warnConstantNames(
  ctx: MacroContext,
  arm: Arm,
  match: MatchNames & { scrutineeType: ts.Type | undefined; hasElse: boolean }
): void {
  const checker = ctx.typeChecker;
  const constants = namesInValuePosition(checker, arm.pattern, match).flatMap(
    ({ id, types }): ConstantName[] => {
      const constant = match.binds(id) ? constantNamed(checker, id) : undefined;
      if (!constant || (arm.guard && reads(checker, arm.guard, constant.symbol))) return [];
      const { type } = constant;
      if (types && !types.some((t) => mayEqual(checker, t, type))) return [];
      // Where the type lists the constant's value, only the literal covers it, and takes it
      // from the type in the arms that follow. A guard does neither.
      const isListed = types?.some((t) => t.flags & ONE_VALUE && mayEqual(checker, t, type));
      return [{ id, literal: isListed ? literalOf(checker, type, id) : undefined }];
    }
  );
  if (constants.length === 0) return;
  const written = comparison(checker, arm, constants, match.taken);
  const form = arm.clause ? SWITCH : CHAIN;
  constants.forEach(({ id, literal }, i) => {
    const how = literal ? "write its value: " : "name the value and test it in a guard: ";
    const name = written?.names[i] ?? "v";
    const example = literal
      ? form.value(printFixNode(literal, ctx.sourceFile))
      : form.guard(name, id.text);
    // An arm of several lines may have comments, which don't fit on one.
    const isShort = written && written.arm.length <= MAX_SHOWN && !/[\r\n]/.test(written.arm);
    ctx
      .diagnostic(TS9231)
      .at(id)
      .withArgs({ name: id.text })
      .help(
        `To compare with ${id.text}, ${how}${isShort ? written.arm : example}` +
          (literal || match.hasElse
            ? ""
            : `. An arm with a guard covers no value, so this match may need ${form.rest}`)
      )
      // It rewrites the whole arm, so it is offered once.
      .fix(i === 0 ? written?.fix : undefined)
      .emit();
  });
}

/** Longer than this, an arm is shown as an example of the form instead. */
const MAX_SHOWN = 100;

/** The names in a pattern that are written as a value: not `{ name }`, and not `...name`. */
function namesInValuePosition(
  checker: ts.TypeChecker,
  pattern: ts.Expression,
  { scrutineeType, extractorFor }: MatchNames & { scrutineeType: ts.Type | undefined }
): BoundName[] {
  const inside = (node: ts.Expression, types: Members): BoundName[] => {
    if (ts.isIdentifier(node)) return [{ id: node, types }];
    if (ts.isArrayLiteralExpression(node)) {
      const rest = node.elements.findIndex(ts.isSpreadElement);
      return node.elements.flatMap((e, i) => {
        if (ts.isSpreadElement(e)) {
          return ts.isIdentifier(e.expression) ? [] : inside(e.expression, undefined);
        }
        // After a rest, any of the elements.
        const key = rest < 0 || i < rest ? String(i) : undefined;
        return inside(e, fieldTypes(checker, types, key, ts.IndexKind.Number));
      });
    }
    if (ts.isCallExpression(node)) {
      const { expression: name, arguments: parts } = node;
      if (!ts.isIdentifier(name) || isSyntheticNode(name)) return [];
      const extractor = extractorFor(name);
      if (extractor) {
        return parts.flatMap((a, i) => inside(a, payloadTypes(checker, extractor, types, i)));
      }
      // `Date(d)` is a type test, and `d` the whole value.
      return parts.flatMap((a) => inside(a, typesTested(checker, name, types)));
    }
    if (!ts.isObjectLiteralExpression(node)) return [];
    return node.properties.flatMap((p) => {
      if (!ts.isPropertyAssignment(p)) return [];
      const { name } = p;
      const isKnown = ts.isIdentifier(name) || ts.isStringLiteralLike(name);
      return inside(
        p.initializer,
        isKnown ? fieldTypes(checker, types, name.text, ts.IndexKind.String) : undefined
      );
    });
  };
  return inside(pattern, membersOf(checker, scrutineeType));
}

function membersOf(checker: ts.TypeChecker, type: ts.Type | undefined): Members {
  const known = type && (checker.getBaseConstraintOfType(type) ?? type);
  if (!known || known.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  return known.isUnion() ? known.types : [known];
}

/** The types that field `key` (any element, without one) has in those of `types` that have it. */
function fieldTypes(
  checker: ts.TypeChecker,
  types: Members,
  key: string | undefined,
  kind: ts.IndexKind
): Members {
  const fields = (types ?? []).flatMap((t) => {
    const field = key === undefined ? undefined : checker.getPropertyOfType(t, key);
    const type = field ? checker.getTypeOfSymbol(field) : checker.getIndexTypeOfType(t, kind);
    return type ? [membersOf(checker, type)] : [];
  });
  return together(fields);
}

/** All of `parts`; nothing is known when one of them isn't, or there are none. */
function together(parts: readonly Members[]): Members {
  const known = parts.filter((m) => m !== undefined);
  return known.length > 0 && known.length === parts.length ? known.flat() : undefined;
}

/** The types of an extractor's `i`th argument, for those of `types` that it takes. */
function payloadTypes(
  checker: ts.TypeChecker,
  extractor: ExtractorDef,
  types: Members,
  i: number
): Members {
  const payloads = (types ?? []).flatMap((t) => {
    const type = extractor.payloadTyping?.(t)?.types[i];
    return type ? [membersOf(checker, type)] : [];
  });
  return together(payloads);
}

/** Those of `types` that the type test `Name(…)` lets through: `Number`, a class. */
function typesTested(checker: ts.TypeChecker, name: ts.Identifier, types: Members): Members {
  const prototype = checker.getTypeAtLocation(name).getProperty("prototype");
  const instance = prototype && checker.getTypeOfSymbol(prototype);
  if (!instance || instance.flags & ts.TypeFlags.Any) return types;
  return (types ?? [instance]).flatMap((t) => {
    if (checker.isTypeAssignableTo(t, instance)) return [t];
    const isWider = t.flags & ts.TypeFlags.Instantiable || checker.isTypeAssignableTo(instance, t);
    return isWider ? [instance] : [];
  });
}

/** Can a value of type `value` be the constant? */
function mayEqual(checker: ts.TypeChecker, value: ts.Type, constant: ts.Type): boolean {
  // What is still generic can be anything.
  if (value.flags & ts.TypeFlags.InstantiableNonPrimitive) return true;
  if (value.isIntersection()) {
    // A branded string is a string when it runs.
    const primitives = value.types.filter((t) => !(t.flags & ts.TypeFlags.Object));
    return primitives.length > 0 && primitives.every((t) => mayEqual(checker, t, constant));
  }
  // An enum's member is assignable to the literal it holds, which isn't to the enum.
  return checker.isTypeAssignableTo(constant, value) || checker.isTypeAssignableTo(value, constant);
}

/** Does `node` read the variable `symbol`? */
function reads(checker: ts.TypeChecker, node: ts.Node, symbol: ts.Symbol): boolean {
  if (ts.isIdentifier(node)) {
    return !isSyntheticNode(node) && resolved(checker, node) === symbol;
  }
  return ts.forEachChild(node, (c) => reads(checker, c, symbol)) === true;
}

/** The variable that `id` names, through an import. */
function resolved(checker: ts.TypeChecker, id: ts.Identifier): ts.Symbol | undefined {
  // The name in `{ id }` is the new object's field to the checker.
  const symbol = ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** Types with one value. */
const ONE_VALUE =
  ts.TypeFlags.Literal | ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.Null | ts.TypeFlags.Undefined;

/**
 * The `const` that `id` names, when it holds one known value, and that value's
 * type. Read from the declaration the name resolves to in scope (through an
 * import too): its type, or its initializer's, since `const MAX: number = 10`
 * doesn't say it. `const n: "a" | "b"` narrowed to `"a"` is no constant.
 */
function constantNamed(
  checker: ts.TypeChecker,
  id: ts.Identifier
): { symbol: ts.Symbol; type: ts.Type } | undefined {
  if (isSyntheticNode(id)) return undefined;
  const symbol = resolved(checker, id);
  return symbol && constantOf(checker, symbol, id);
}

/** {@link constantNamed}, for the variable `symbol` as `at` sees it. */
export function constantOf(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  at: ts.Node
): { symbol: ts.Symbol; type: ts.Type } | undefined {
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol.valueDeclaration;
  if (
    !declaration ||
    !(ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)) ||
    (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const
  ) {
    return undefined;
  }
  const variable = ts.isBindingElement(declaration)
    ? ts.walkUpBindingElementsAndPatterns(declaration)
    : declaration;
  if (!hasValueAt(variable, at)) return undefined;
  const type = checker.getTypeOfSymbol(symbol);
  if (type.flags & ONE_VALUE) return { symbol, type };
  if (declaration !== variable || !variable.initializer) return undefined;
  const value = checker.getTypeAtLocation(withoutCasts(variable.initializer));
  return value.flags & ONE_VALUE ? { symbol, type: value } : undefined;
}

/**
 * Does `variable` have its value at `at`? Not in its own initializer, and not
 * above it, unless `at` is in a function, which is called later. The cases of a
 * switch are one scope, but a case doesn't run another case's declarations.
 */
function hasValueAt(
  variable: ts.VariableDeclaration | ts.ParameterDeclaration,
  at: ts.Node
): boolean {
  const isInside = (node: ts.Node): boolean => !!ts.findAncestor(at, (n) => n === node);
  if (isInside(variable)) return false;
  const scope = variable.parent.parent.parent;
  if (ts.isCaseOrDefaultClause(scope) && !isInside(scope)) return false;
  const functionOf = (node: ts.Node) =>
    ts.findAncestor(node, (n) => ts.isFunctionLike(n) || ts.isSourceFile(n));
  return variable.end <= at.pos || functionOf(variable) !== functionOf(at);
}

/** The expression inside parentheses and casts, which can say less of its value. */
function withoutCasts(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/**
 * The pattern for the one value of `type`, written at `at`. Undefined where a
 * pattern can't be written: a bigint, a symbol, an enum that isn't in scope.
 */
function literalOf(checker: ts.TypeChecker, type: ts.Type, at: ts.Node): ts.Expression | undefined {
  if (type.flags & ts.TypeFlags.Undefined) return f.createIdentifier("undefined");
  if (type.flags & ts.TypeFlags.BigIntLiteral) return undefined;
  const node = checker.typeToTypeNode(type, at, ts.NodeBuilderFlags.NoTruncation);
  if (!node) return undefined;
  if (ts.isLiteralTypeNode(node)) return node.literal;
  // `Role.Admin`, where that is a value too: not when only the type `Role` is imported.
  if (!ts.isTypeReferenceNode(node) || !ts.isQualifiedName(node.typeName)) return undefined;
  if (valueNamed(checker, node.typeName, at) !== type.symbol) return undefined;
  const asValue = (name: ts.EntityName): ts.Expression =>
    ts.isIdentifier(name)
      ? f.createIdentifier(name.text)
      : f.createPropertyAccessExpression(asValue(name.left), name.right.text);
  return asValue(node.typeName);
}

/** What `name` is at `at`, written as a value. Nothing through a type-only import. */
function valueNamed(
  checker: ts.TypeChecker,
  name: ts.EntityName,
  at: ts.Node
): ts.Symbol | undefined {
  let symbol: ts.Symbol | undefined;
  if (ts.isIdentifier(name)) {
    symbol = checker.resolveName(name.text, at, ts.SymbolFlags.Value, false);
  } else {
    const container = valueNamed(checker, name.left, at);
    const members = container ? checker.getExportsOfModule(container) : [];
    symbol = members.find((s) => s.name === name.right.text);
  }
  while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    if (symbol.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return undefined;
    symbol = checker.getImmediateAliasedSymbol(symbol);
  }
  return symbol;
}

const editOf = (sf: ts.SourceFile, start: number, end: number, newText: string): FixEdit => ({
  file: sf.fileName,
  start,
  end,
  newText,
});

/** Where an arm is in the file, and what adds a test to it, before its guard. */
interface WrittenArm {
  start: number;
  end: number;
  show: (text: string) => string;
  testedBy: (test: ts.Expression) => FixEdit[];
}

/** Undefined for an arm that isn't written in the file. */
function writtenArm({ pattern, guard, clause }: Arm): WrittenArm | undefined {
  const isWritten = (...nodes: (ts.Node | undefined)[]) =>
    nodes.every((n) => n && !isSyntheticNode(n));
  if (!isWritten(pattern)) return undefined;
  const sf = pattern.getSourceFile();
  if (clause) {
    if (!isWritten(clause)) return undefined;
    return {
      start: clause.getStart(sf),
      end: clause.expression.end,
      show: (text) => `${text}:`,
      // Also inside parentheses round the pattern: every `&&` of the label is a guard.
      testedBy: (test) => [editOf(sf, pattern.end, pattern.end, ` && ${printFixNode(test, sf)}`)],
    };
  }
  const caseCall = pattern.parent;
  const last = guard ? guard.parent : caseCall;
  if (
    !isWritten(caseCall, last, ...(guard ? [guard] : [])) ||
    !ts.isCallExpression(caseCall) ||
    !ts.isPropertyAccessExpression(caseCall.expression)
  ) {
    return undefined;
  }
  return {
    start: caseCall.expression.name.getStart(sf),
    end: last.end,
    show: (text) => `.${text}`,
    testedBy: (test) => {
      const printed = printFixNode(test, sf);
      if (!guard) return [editOf(sf, caseCall.end, caseCall.end, `.if(${printed})`)];
      // The factory puts parentheses round an operand of `&&` that needs them.
      const and = f.createLogicalAnd(test, guard);
      const wrap = ts.isBinaryExpression(and) && and.right !== guard;
      const start = guard.getStart(sf);
      const edit = editOf(sf, start, start, `${printed} && ${wrap ? "(" : ""}`);
      return wrap ? [edit, editOf(sf, guard.end, guard.end, ")")] : [edit];
    },
  };
}

/**
 * The arm that compares: with a new name for each constant and a guard, or with
 * the literal. `.case({ kind: FOO }).if(ok)` becomes
 * `.case({ kind: v }).if(v === FOO && ok)`, and `case { kind: FOO } && ok:`
 * becomes `case { kind: v } && v === FOO && ok:`. Not a safe fix: the arm
 * matched every value, and then it doesn't.
 */
function comparison(
  checker: ts.TypeChecker,
  arm: Arm,
  constants: readonly ConstantName[],
  taken: ReadonlySet<string>
): { arm: string; names: readonly string[]; fix: DiagnosticFix } | undefined {
  const place = writtenArm(arm);
  if (!place) return undefined;
  const { pattern } = arm;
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
  const edits = written.map(({ id, text }) => editOf(sf, id.getStart(sf), id.end, text));
  const tests = written.flatMap((w): ts.Expression[] => (w.test ? [w.test] : []));
  if (tests.length > 0) {
    edits.push(...place.testedBy(tests.reduce((a, b) => f.createLogicalAnd(a, b))));
  }

  const from = place.start;
  let text = sf.text.slice(from, place.end);
  for (const e of [...edits].reverse()) {
    text = text.slice(0, e.start - from) + e.newText + text.slice(e.end - from);
  }
  return {
    arm: place.show(text),
    names: written.map((w) => w.text),
    fix: {
      id: "compare-with-constant",
      description: `Compare with ${constants.map((c) => c.id.text).join(", ")}`,
      preferred: true,
      safe: false,
      edits,
    },
  };
}
