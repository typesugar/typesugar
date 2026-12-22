/**
 * Conditions in a function body, as the prover reads them (PEP-069 Wave 3,
 * BUILD-TIME ONLY).
 *
 * The prover compares names as text, and a body can use one name for two
 * variables. So a condition is not printed: it is rebuilt from the syntax tree
 * with one name per symbol, and only from the shapes whose meaning the prover
 * has right. Anything else gives no term, which costs a fact or a proof.
 */

import * as ts from "typescript";
import {
  declaredExportOf,
  globalRegistry,
  type ExpressionMacro,
  type MacroContext,
} from "@typesugar/core";
import { A_STRING, callsBuiltin, isLibSymbol, returnTypeOfBuiltin } from "./builtin-calls.js";
import { membersOf } from "./current-types.js";
import { exprKey, type BinaryOp, type Expr } from "./expr.js";
import { STANDARD_GLOBALS } from "./predicate-scope.js";
import { resolveRefinement } from "./refinement-index.js";
import { fixedPropertyType, isField } from "./stability.js";
import type { ValueType } from "./type-facts.js";
import { kindOf, unwrap, type Kind } from "./values.js";
import { variableOf, type FunctionVariables } from "./variables.js";

/** An expression with what its value depends on. */
export interface Term {
  readonly expr: Expr;
  readonly kind: Kind;
  readonly type: ts.Type;
  /** The variables it reads. */
  readonly variables: ReadonlySet<ts.Symbol>;
  /** Does it read a property or an element? */
  readonly readsObject: boolean;
  /** Can an effect change its value? */
  readonly untilEffect: boolean;
  /** May it be undefined whatever its type says (an element past the end)? */
  readonly mayBeMissing: boolean;
  /** The paths in it that do not hold numbers, for the rules that need them to. */
  readonly valueTypes: Readonly<Record<string, ValueType>>;
}

/** Where a condition is read. */
export interface Place {
  /**
   * The name that stands for the return value, and the value. A value that is
   * not known leaves every condition that names it without a term.
   */
  readonly result?: { readonly name: string; readonly value: Term | undefined };
  /** A body whose own variables the condition cannot see where it runs. */
  readonly outside?: ts.Node;
  /** Is this predicate among the facts there? */
  readonly holds?: (predicate: string) => boolean;
  /**
   * What the condition's names stand for, when it is about another function's
   * variables (`callee-summary.ts`). Any other name must be a standard global's.
   * The checker is not asked about such a condition: it may be of no file.
   */
  readonly names?: ReadonlyMap<string, Term | undefined>;
}

const NOTHING: ReadonlySet<ts.Symbol> = new Set();

const RELATIONAL: Partial<Record<ts.SyntaxKind, BinaryOp>> = {
  [ts.SyntaxKind.LessThanToken]: "<",
  [ts.SyntaxKind.LessThanEqualsToken]: "<=",
  [ts.SyntaxKind.GreaterThanToken]: ">",
  [ts.SyntaxKind.GreaterThanEqualsToken]: ">=",
};
const EQUALITY: Partial<Record<ts.SyntaxKind, BinaryOp>> = {
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: "===",
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: "!==",
  [ts.SyntaxKind.EqualsEqualsToken]: "==",
  [ts.SyntaxKind.ExclamationEqualsToken]: "!=",
};
const ARITHMETIC: Partial<Record<ts.SyntaxKind, BinaryOp>> = {
  [ts.SyntaxKind.PlusToken]: "+",
  [ts.SyntaxKind.MinusToken]: "-",
  [ts.SyntaxKind.AsteriskToken]: "*",
  [ts.SyntaxKind.SlashToken]: "/",
  [ts.SyntaxKind.PercentToken]: "%",
  [ts.SyntaxKind.AsteriskAsteriskToken]: "**",
};
const LOGICAL: Partial<Record<ts.SyntaxKind, BinaryOp>> = {
  [ts.SyntaxKind.AmpersandAmpersandToken]: "&&",
  [ts.SyntaxKind.BarBarToken]: "||",
};
/** `!(a === b)` is `a !== b`, NaN included. (`!(a < b)` is not `a >= b`.) */
const UNEQUAL: Partial<Record<BinaryOp, BinaryOp>> = {
  "===": "!==",
  "!==": "===",
  "==": "!=",
  "!=": "==",
};

/** May {@link Terms} give a condition with this operator a meaning? */
export const isReadOperator = (kind: ts.SyntaxKind): boolean =>
  (RELATIONAL[kind] ?? EQUALITY[kind] ?? ARITHMETIC[kind] ?? LOGICAL[kind]) !== undefined;

/** The kinds of value that never change and that facts can compare. */
export const COMPARED: ReadonlySet<Kind> = new Set<Kind>(["number", "string", "boolean"]);

export class Terms {
  private readonly checker: ts.TypeChecker;
  private readonly names = new Map<ts.Symbol, string>();
  /** The path of each element read (`xs[i]`), and the name standing for it. */
  private readonly elements = new Map<string, string>();
  /** A standard global keeps its name, so no variable may have it. */
  private readonly taken = new Set<string>(STANDARD_GLOBALS);
  private readonly constants = new Map<ts.Symbol, Expr | undefined>();

  constructor(
    private readonly ctx: MacroContext,
    readonly variables: FunctionVariables,
    parameters: Iterable<ts.Symbol>
  ) {
    this.checker = ctx.typeChecker;
    // First, so that a refined parameter's facts, which are text, name it.
    for (const parameter of parameters) this.nameOf(parameter);
  }

  /** The one name `variable` has in every term: its own, unless that is taken. */
  nameOf(variable: ts.Symbol): string {
    let name = this.names.get(variable);
    if (name === undefined) {
      name = this.unused(variable.name);
      this.names.set(variable, name);
    }
    return name;
  }

  private unused(name: string): string {
    let candidate = name;
    for (let n = 2; this.taken.has(candidate); n++) candidate = `${name}$${n}`;
    this.taken.add(candidate);
    return candidate;
  }

  /**
   * What `condition` being true (or being false) says, one term for each part
   * of it. An undefined part says something no term can.
   */
  condition(condition: ts.Expression, truth: boolean, place: Place = {}): Array<Term | undefined> {
    const node = unwrap(condition);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      return this.condition(node.operand, !truth, place);
    }
    if (ts.isBinaryExpression(node)) {
      const both = truth ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken;
      if (node.operatorToken.kind === both) {
        const left = this.condition(node.left, truth, place);
        return [
          ...left,
          ...this.condition(
            node.right,
            truth,
            withFacts(
              place,
              left.map((t) => t && exprKey(t.expr))
            )
          ),
        ];
      }
    }
    const term = this.read(node, place);
    return [term && (truth ? term : this.negated(term))];
  }

  private negated(term: Term): Term {
    const { expr } = term;
    const op = expr.kind === "binary" ? UNEQUAL[expr.op] : undefined;
    return {
      ...term,
      kind: "boolean",
      type: this.checker.getBooleanType(),
      expr: expr.kind === "binary" && op ? { ...expr, op } : { kind: "unary", op: "!", arg: expr },
    };
  }

  /** The value of `expression`, or undefined when no term has its meaning. */
  read(expression: ts.Expression, place: Place = {}): Term | undefined {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) return this.readName(node, place);
    const literal = this.literal(node);
    if (literal) return this.term(literal, this.typeOfLiteral(literal), []);
    if (ts.isPropertyAccessExpression(node)) return this.readProperty(node, place);
    if (ts.isElementAccessExpression(node)) return this.readElement(node, place);
    if (ts.isPrefixUnaryExpression(node)) return this.readUnary(node, place);
    if (ts.isTypeOfExpression(node)) {
      const of = this.read(node.expression, place);
      const expr: Expr | undefined = of && { kind: "unary", op: "typeof", arg: of.expr };
      return expr && this.term(expr, this.checker.getStringType(), [of!]);
    }
    if (ts.isBinaryExpression(node)) return this.readBinary(node, place);
    if (ts.isCallExpression(node)) return this.readCall(node, place);
    return undefined;
  }

  private term(expr: Expr, type: ts.Type, parts: readonly Term[]): Term {
    return {
      expr,
      type,
      // A literal's kind is what is written, even without strictNullChecks.
      kind: LITERAL_KINDS[expr.kind] ?? kindOf(this.checker, type),
      variables: parts.length === 0 ? NOTHING : new Set(parts.flatMap((p) => [...p.variables])),
      readsObject: parts.some((p) => p.readsObject),
      untilEffect: parts.some((p) => p.untilEffect),
      mayBeMissing: false,
      valueTypes: Object.assign({}, ...parts.map((p) => p.valueTypes)),
    };
  }

  /** What `term`, a variable or a property, holds, for the prover's rules. */
  private withValueType(term: Term): Term {
    if (term.kind === "number") return term;
    return { ...term, valueTypes: { ...term.valueTypes, [exprKey(term.expr)]: "other" } };
  }

  /**
   * What `declared`, the type of `expr`, is narrowed to by the facts that hold.
   *
   * TypeScript's own narrowing is not used: it outlasts a call that changes the
   * property, and a fact does not. So this knows fewer tests: `typeof x`,
   * comparison with `undefined` or `null`, truth, and a literal tag.
   */
  private narrowed(expr: Expr, declared: ts.Type, { holds }: Place): ts.Type {
    if (!holds) return declared;
    const is = (op: BinaryOp, left: Expr, right: Expr): boolean =>
      holds(exprKey({ kind: "binary", op, left, right })) ||
      holds(exprKey({ kind: "binary", op, left: right, right: left }));
    const isNot = (value: "undefined" | "null"): boolean =>
      holds(exprKey(expr)) ||
      is("!==", expr, { kind: "nullish", value }) ||
      is("!=", expr, { kind: "nullish", value: "undefined" }) ||
      is("!=", expr, { kind: "nullish", value: "null" });
    const kindIs = (op: "===" | "!==", kind: Kind): boolean =>
      is(op, { kind: "unary", op: "typeof", arg: expr }, { kind: "str", value: kind });

    const members = membersOf(declared);
    const possible = members.filter((member) => {
      if (member.flags & ts.TypeFlags.Undefined) return !isNot("undefined");
      if (member.flags & ts.TypeFlags.Null) return !isNot("null");
      const kind = kindOf(this.checker, member);
      return kind === "other"
        ? !this.hasOtherTag(expr, member, members, is, holds)
        : !kindIs("!==", kind);
    });
    for (const [kind, type] of [
      ["number", this.checker.getNumberType()],
      ["string", this.checker.getStringType()],
      ["boolean", this.checker.getBooleanType()],
    ] as const) {
      if (kindOf(this.checker, declared) === kind) return declared;
      const isAll = possible.every((member) => kindOf(this.checker, member) === kind);
      if ((isAll && possible.length > 1) || kindIs("===", kind)) return type;
    }
    return possible.length === 1 ? possible[0] : declared;
  }

  /** Do the facts give `expr` a literal tag (`r.kind === "ok"`) that `member` doesn't have? */
  private hasOtherTag(
    expr: Expr,
    member: ts.Type,
    members: readonly ts.Type[],
    is: (op: BinaryOp, left: Expr, right: Expr) => boolean,
    holds: (predicate: string) => boolean
  ): boolean {
    if (members.length < 2) return false;
    const literalsOf = (type: ts.Type, name: string): readonly Expr[] | undefined => {
      const property = this.checker.getPropertyOfType(type, name);
      const values = property && membersOf(this.checker.getTypeOfSymbol(property)).map(literalOf);
      return values?.every((v) => v !== undefined) ? values : undefined;
    };
    return this.checker.getPropertiesOfType(member).some(({ name }) => {
      const own = literalsOf(member, name);
      if (!own) return false;
      const tag: Expr = { kind: "member", object: expr, name };
      const isTag = (value: Expr): boolean =>
        is("===", tag, value) ||
        (value.kind === "bool" &&
          holds(exprKey(value.value ? tag : { kind: "unary", op: "!", arg: tag })));
      const ownKeys = new Set(own.map(exprKey));
      return (
        own.every((value) => is("!==", tag, value)) ||
        members.some((other) =>
          literalsOf(other, name)?.some((value) => !ownKeys.has(exprKey(value)) && isTag(value))
        )
      );
    });
  }

  /** Is `node` read from the return value? The checker takes its name for another variable. */
  private isOfResult(node: ts.Expression, place: Place): boolean {
    const from = unwrap(node);
    if (ts.isIdentifier(from)) return from.text === place.result?.name;
    return (
      (ts.isPropertyAccessExpression(from) ||
        ts.isElementAccessExpression(from) ||
        ts.isCallExpression(from)) &&
      this.isOfResult(from.expression, place)
    );
  }

  private typeOfLiteral({ kind, ...literal }: Expr): ts.Type {
    if (kind === "num") return this.checker.getNumberType();
    if (kind === "str") return this.checker.getStringType();
    if (kind === "bool") return this.checker.getBooleanType();
    return "value" in literal && literal.value === "null"
      ? this.checker.getNullType()
      : this.checker.getUndefinedType();
  }

  private literal(node: ts.Expression): Expr | undefined {
    if (ts.isNumericLiteral(node)) {
      const value = Number(node.text);
      return Number.isFinite(value) ? { kind: "num", value } : undefined;
    }
    if (ts.isStringLiteralLike(node)) return { kind: "str", value: node.text };
    switch (node.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return { kind: "bool", value: true };
      case ts.SyntaxKind.FalseKeyword:
        return { kind: "bool", value: false };
      case ts.SyntaxKind.NullKeyword:
        return { kind: "nullish", value: "null" };
    }
    return undefined;
  }

  private readName(node: ts.Identifier, place: Place): Term | undefined {
    // By text: inside the condition the name is bound around everything else.
    if (node.text === place.result?.name) return place.result.value;
    if (place.names) {
      return place.names.has(node.text) ? place.names.get(node.text) : this.namedValue(node.text);
    }
    const variable = variableOf(this.checker, node);
    if (!variable) return undefined;
    const isGlobal =
      node.text === "undefined" ? !variable.declarations?.length : this.isGlobal(variable);
    const value = isGlobal ? this.namedValue(node.text) : undefined;
    if (value) return value;
    const lasting = this.variables.lasting(variable);
    if (!lasting) return undefined;
    const [declaration] = variable.declarations ?? [];
    if (place.outside && declaration && isInside(declaration, place.outside)) return undefined;
    const type = this.checker.getTypeAtLocation(node);
    const term = this.term({ kind: "id", name: this.nameOf(variable) }, type, []);
    // A `let` holding an object: its facts would be about the object's state.
    if (lasting === "local" && term.kind === "other") return undefined;
    this.noteConstant(variable, declaration, term.kind);
    // The variable's value can't change, but what the object holds can.
    const current =
      term.kind === "other"
        ? this.narrowed(term.expr, this.checker.getTypeOfSymbol(variable), place)
        : type;
    return this.withValueType({ ...term, type: current, variables: new Set([variable]) });
  }

  /** The globals that are values: `undefined`, `NaN` and `Infinity`. */
  private namedValue(name: string): Term | undefined {
    if (name === "undefined") {
      return this.term(
        { kind: "nullish", value: "undefined" },
        this.checker.getUndefinedType(),
        []
      );
    }
    return name === "NaN" || name === "Infinity"
      ? this.term({ kind: "id", name }, this.checker.getNumberType(), [])
      : undefined;
  }

  private isGlobal(symbol: ts.Symbol): boolean {
    return isLibSymbol(this.ctx.program, symbol);
  }

  private readProperty(node: ts.PropertyAccessExpression, place: Place): Term | undefined {
    if (ts.isOptionalChain(node) || !ts.isIdentifier(node.name)) return undefined;
    const object = this.read(node.expression, place);
    if (!object) return undefined;
    const name = node.name.text;
    const expr: Expr = { kind: "member", object: object.expr, name };
    if (object.kind === "string") {
      if (name !== "length") return undefined;
      const { expr: string } = object;
      const length: Expr =
        string.kind === "str" ? { kind: "num", value: string.value.length } : expr;
      return this.term(length, this.checker.getNumberType(), [object]);
    }
    if (object.kind !== "other") return undefined;
    const type = this.checker.getNonNullableType(object.type);
    const property = this.checker.getPropertyOfType(type, name);
    if (!property || !isField(type, name)) return undefined;
    const of = this.narrowed(expr, this.checker.getTypeOfSymbol(property), place);
    // A `@frozen` value (a `Vec`) is frozen, which fixes some of its properties.
    const isFixed =
      resolveRefinement(this.ctx.program, type)?.refinement.frozen === true &&
      fixedPropertyType(this.ctx.program, type, name, node) !== undefined;
    return this.withValueType({
      ...this.term(expr, of, [object]),
      readsObject: true,
      untilEffect: object.untilEffect || !isFixed,
      mayBeMissing: true,
    });
  }

  /** `xs[i]`, under a name of its own: the prover has no elements. */
  private readElement(node: ts.ElementAccessExpression, place: Place): Term | undefined {
    if (ts.isOptionalChain(node) || this.isOfResult(node, place) || place.names) return undefined;
    const object = this.read(node.expression, place);
    const index = this.read(node.argumentExpression, place);
    if (!object || !index || (index.kind !== "number" && index.kind !== "string")) return undefined;
    const isString = object.kind === "string";
    if (!isString && object.kind !== "other") return undefined;
    const type = this.checker.getNonNullableType(object.type);
    const isPlain =
      isString ||
      this.checker.isArrayType(type) ||
      this.checker.isTupleType(type) ||
      (index.expr.kind === "str" && isField(type, index.expr.value));
    if (!isPlain || this.checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) return undefined;
    const path = `${exprKey(object.expr)}[${exprKey(index.expr)}]`;
    let name = this.elements.get(path);
    if (name === undefined) this.elements.set(path, (name = this.unused("element")));
    const expr: Expr = { kind: "id", name };
    const key = index.expr.kind === "num" || index.expr.kind === "str" ? index.expr : undefined;
    if (index.kind === "string" && !key) return undefined; // `xs[k]`: any property
    const property = !isString && key && this.checker.getPropertyOfType(type, String(key.value));
    const declared = property
      ? this.checker.getTypeOfSymbol(property)
      : isString
        ? this.checker.getStringType()
        : this.checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    if (!declared) return undefined;
    return this.withValueType({
      ...this.term(expr, this.narrowed(expr, declared, place), [object, index]),
      readsObject: true,
      untilEffect: !isString || object.untilEffect || index.untilEffect,
      mayBeMissing: true,
    });
  }

  private readUnary(node: ts.PrefixUnaryExpression, place: Place): Term | undefined {
    const arg = this.read(node.operand, place);
    if (!arg) return undefined;
    switch (node.operator) {
      case ts.SyntaxKind.ExclamationToken:
        return this.term(
          { kind: "unary", op: "!", arg: arg.expr },
          this.checker.getBooleanType(),
          [arg]
        );
      case ts.SyntaxKind.MinusToken:
      case ts.SyntaxKind.PlusToken: {
        if (arg.kind !== "number") return undefined;
        const op = node.operator === ts.SyntaxKind.MinusToken ? "-" : "+";
        return this.term({ kind: "unary", op, arg: arg.expr }, this.checker.getNumberType(), [arg]);
      }
    }
    return undefined; // `~x`, and `++x`, which assigns
  }

  private readBinary(node: ts.BinaryExpression, place: Place): Term | undefined {
    const kind = node.operatorToken.kind;
    const op = RELATIONAL[kind] ?? EQUALITY[kind] ?? ARITHMETIC[kind] ?? LOGICAL[kind];
    if (!op) return undefined;
    const left = this.read(node.left, place);
    if (!left) return undefined;
    const right = this.read(
      node.right,
      LOGICAL[kind] ? withFacts(place, saidBy(left.expr, op === "&&")) : place
    );
    if (!right) return undefined;
    const alike = left.kind === right.kind;
    const expr: Expr = { kind: "binary", op, left: left.expr, right: right.expr };
    const boolean = this.checker.getBooleanType();
    if (RELATIONAL[kind]) {
      if (!alike || (left.kind !== "number" && left.kind !== "string")) return undefined;
      return this.term(expr, boolean, [left, right]);
    }
    if (EQUALITY[kind]) {
      const withNullish = left.kind === "nullish" || right.kind === "nullish";
      if (!withNullish && !(alike && COMPARED.has(left.kind))) return undefined;
      // `xs[7] === xs[9]` holds of two missing elements, and says of neither
      // that it is a number.
      if (left.mayBeMissing && right.mayBeMissing) return undefined;
      const known = literalsEqual(left.expr, right.expr);
      if (known !== undefined) {
        const value = known === (op === "===" || op === "==");
        return this.term({ kind: "bool", value }, boolean, []);
      }
      return this.term(expr, boolean, [left, right]);
    }
    if (LOGICAL[kind]) {
      if (left.kind !== "boolean" || right.kind !== "boolean") return undefined;
      // `true || x` is true, and `false || x` is `x`.
      for (const [side, other] of [
        [left, right],
        [right, left],
      ]) {
        if (side.expr.kind === "bool") return side.expr.value === (op === "||") ? side : other;
      }
      return this.term(expr, boolean, [left, right]);
    }
    const adds = kind === ts.SyntaxKind.PlusToken && left.kind === "string";
    if (!alike || !(left.kind === "number" || adds)) return undefined;
    const type = adds ? this.checker.getStringType() : this.checker.getNumberType();
    return this.term(expr, type, [left, right]);
  }

  /** A built-in a condition may call, of primitives: the same arguments give the same result. */
  private readCall(node: ts.CallExpression, place: Place): Term | undefined {
    const { names } = place;
    if (!names && (this.isOfResult(node, place) || !callsBuiltin(this.ctx.program, node))) {
      return undefined;
    }
    const callee = unwrap(node.expression);
    const args: Term[] = [];
    for (const argument of node.arguments) {
      const term = ts.isSpreadElement(argument) ? undefined : this.read(argument, place);
      if (!term || term.kind === "other") return undefined;
      args.push(term);
    }
    const global = (e: ts.Expression): (Expr & { readonly name: string }) | undefined => {
      if (!ts.isIdentifier(e) || !STANDARD_GLOBALS.has(e.text)) return undefined;
      if (names) return names.has(e.text) ? undefined : { kind: "id", name: e.text };
      const symbol = variableOf(this.checker, e);
      return symbol && this.isGlobal(symbol) ? { kind: "id", name: e.text } : undefined;
    };
    const parts = [...args];
    const { program } = this.ctx;
    const itself = global(callee);
    let called: Expr | undefined = itself;
    let type = names && itself && returnTypeOfBuiltin(program, undefined, itself.name);
    if (!called && ts.isPropertyAccessExpression(callee)) {
      const { text: name } = callee.name;
      const owner = global(unwrap(callee.expression));
      let object: Expr | undefined = owner;
      if (!object) {
        const receiver = this.read(callee.expression, place);
        if (receiver?.kind !== "string") return undefined;
        parts.push(receiver);
        object = receiver.expr;
      }
      called = { kind: "member", object, name };
      type = names && returnTypeOfBuiltin(program, owner?.name ?? A_STRING, name);
    }
    if (!names) type = this.checker.getTypeAtLocation(node);
    if (!called || !type) return undefined;
    return this.term({ kind: "call", callee: called, args: args.map((a) => a.expr) }, type, parts);
  }

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  /** `const MAX = 100`: a fact wherever `MAX` is, so it is looked up, not carried. */
  constant(variable: ts.Symbol): Expr | undefined {
    return this.constants.get(variable);
  }

  private noteConstant(
    variable: ts.Symbol,
    declaration: ts.Declaration | undefined,
    kind: Kind
  ): void {
    if (this.constants.has(variable) || !COMPARED.has(kind)) return;
    this.constants.set(variable, undefined);
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer ||
      !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) ||
      // Of this file only: a build does not redo a file because the value of a
      // constant it imports changed.
      declaration.getSourceFile() !== this.ctx.sourceFile
    ) {
      return;
    }
    this.constants.set(variable, this.constantValue(unwrap(declaration.initializer)));
  }

  private constantValue(node: ts.Expression): Expr | undefined {
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      const arg = this.constantValue(unwrap(node.operand));
      return arg?.kind === "num" ? { kind: "unary", op: "-", arg } : undefined;
    }
    if (ts.isCallExpression(node) && node.pos >= 0) {
      const callee = declaredExportOf(this.checker, unwrap(node.expression));
      if (callee?.module !== "@typesugar/macros" || callee.name !== "comptime") return undefined;
      // The macro evaluates a call once per transform, so this is the value the
      // constant will have even if evaluating it again would give another.
      const comptime = globalRegistry.getByModuleExport("typesugar", "comptime", "expression") as
        | ExpressionMacro
        | undefined;
      const value = comptime?.expand(this.ctx, node, node.arguments);
      return value && value !== node ? this.constantValue(value) : undefined;
    }
    return this.literal(node);
  }
}

const LITERAL_KINDS: Partial<Record<Expr["kind"], Kind>> = {
  num: "number",
  str: "string",
  bool: "boolean",
  nullish: "nullish",
};

/** A literal type as a term's expression. */
function literalOf(type: ts.Type): Expr | undefined {
  if (type.isStringLiteral()) return { kind: "str", value: type.value };
  if (type.isNumberLiteral()) return { kind: "num", value: type.value };
  if (type.flags & ts.TypeFlags.BooleanLiteral) {
    return { kind: "bool", value: (type as { intrinsicName?: string }).intrinsicName === "true" };
  }
  if (type.flags & ts.TypeFlags.Undefined) return { kind: "nullish", value: "undefined" };
  return type.flags & ts.TypeFlags.Null ? { kind: "nullish", value: "null" } : undefined;
}

/** The predicates that `expr` being `truth` makes true. */
function saidBy(expr: Expr, truth: boolean): readonly string[] {
  if (expr.kind === "unary" && expr.op === "!") return saidBy(expr.arg, !truth);
  if (expr.kind === "binary" && expr.op === (truth ? "&&" : "||")) {
    return [...saidBy(expr.left, truth), ...saidBy(expr.right, truth)];
  }
  if (truth) return [exprKey(expr)];
  const op = expr.kind === "binary" ? UNEQUAL[expr.op] : undefined;
  return [
    exprKey(expr.kind === "binary" && op ? { ...expr, op } : { kind: "unary", op: "!", arg: expr }),
  ];
}

/** `place` with more predicates known there. */
function withFacts(place: Place, predicates: ReadonlyArray<string | undefined>): Place {
  const known = new Set(predicates);
  return { ...place, holds: (p) => known.has(p) || place.holds?.(p) === true };
}

/** Are two literals of one kind equal? Undefined when either is not a literal. */
function literalsEqual(a: Expr, b: Expr): boolean | undefined {
  const isLiteral = (e: Expr): e is Expr & { value: unknown } => e.kind in LITERAL_KINDS;
  return isLiteral(a) && isLiteral(b) && a.kind === b.kind && a.kind !== "nullish"
    ? a.value === b.value
    : a.kind === "nullish" && b.kind === "nullish" && a.value === b.value
      ? true
      : undefined;
}

function isInside(node: ts.Node, container: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n; n = n.parent) if (n === container) return true;
  return false;
}
