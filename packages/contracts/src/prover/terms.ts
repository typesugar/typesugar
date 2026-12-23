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
import { exprKey, renamed, showExpr, type BinaryOp, type Expr } from "./expr.js";
import { STANDARD_GLOBALS } from "./predicate-scope.js";
import {
  elementTypeOf,
  quantifierCall,
  rangeCall,
  takesElement,
  type QuantifierCall,
} from "./quantifiers.js";
import { resolveRefinement } from "./refinement-index.js";
import { fixedPropertyType, isField } from "./stability.js";
import type { ValueType } from "./type-facts.js";
import { kindOf, unwrap, type Kind } from "./values.js";
import { variableOf, type Variables } from "./variables.js";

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
  /** Set for `forall` over an array: what it being true says of one element. */
  readonly forEach?: ForEach;
}

/** `forall(array, predicate)`. */
export interface ForEach {
  readonly array: Term;
  /** Does the predicate read the index? */
  readonly takesIndex: boolean;
  /**
   * What the predicate being true of `element` says, as {@link Terms.condition}
   * gives it. Without an `index`, the parts that read it have no term.
   */
  of(
    element: Term,
    index: Term | undefined,
    holds: Place["holds"]
  ): ReadonlyArray<Term | undefined>;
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
  /** The parameters of the predicates around the condition (`x` in `forall(xs, (x) => ...)`). */
  readonly bound?: ReadonlyMap<ts.Symbol, Term | undefined>;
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
/** The operators that give the value of one of their sides. */
const GIVES_A_SIDE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.EqualsToken,
]);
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

/** May a value of `type` be `undefined` or `null`? */
const isNullable = (type: ts.Type): boolean =>
  membersOf(type).some(
    (m) => m.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)
  );

export class Terms {
  private readonly checker: ts.TypeChecker;
  private readonly names = new Map<ts.Symbol, string>();
  /** The variable's own name, by the name it has in terms. */
  private readonly written = new Map<string, string>();
  /** The path of each element read (`xs[i]`), and the name standing for it. */
  private readonly elements = new Map<string, string>();
  /** The element that each of those names stands for. */
  private readonly reads = new Map<string, ElementRead>();
  /** What may be missing, whatever its type says: elements by name, and the `o` of `o!.n`. */
  private readonly absent = new Set<string>();
  /** Which variables may hold `undefined` where their type says otherwise. */
  private readonly unsure = new Map<ts.Symbol, boolean>();
  /** Their names. */
  private readonly unsureNames = new Set<string>();
  /** The names standing for an element, a `forall` or an `exists` that may throw when it is read. */
  private readonly throwing = new Set<string>();
  /** The name standing for each `forall` and `exists`, by what it says, and for what it is about. */
  private readonly quantifiers = new Map<string, string>();
  /** A standard global keeps its name, so no variable may have it. */
  private readonly taken = new Set<string>(STANDARD_GLOBALS);
  private readonly constants = new Map<ts.Symbol, Expr | undefined>();

  constructor(
    private readonly ctx: MacroContext,
    readonly variables: Variables,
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
      this.written.set(name, variable.name);
    }
    return name;
  }

  /** `expr` for a person to read, with the names that the user wrote. */
  show(expr: Expr): string {
    return showExpr(renamed(expr, this.written));
  }

  /** `name`, or one like it that nothing has yet. It has it from now on. */
  unused(name: string): string {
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
      forEach: undefined,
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
    if (ts.isCallExpression(node)) {
      const quantifier = place.names ? undefined : quantifierCall(this.checker, node);
      return quantifier ? this.readQuantifier(quantifier, place) : this.readCall(node, place);
    }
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
    if (place.bound?.size) {
      const parameter = variableOf(this.checker, node);
      if (parameter && place.bound.has(parameter)) {
        const value = place.bound.get(parameter);
        return value && this.asNarrowed(value, place);
      }
    }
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
    if (this.isUnsure(variable)) this.unsureNames.add(exprKey(term.expr));
    // The variable's value can't change, but what the object holds can.
    const current =
      term.kind === "other"
        ? this.narrowed(term.expr, this.checker.getTypeOfSymbol(variable), place)
        : type;
    return this.withValueType({ ...term, type: current, variables: new Set([variable]) });
  }

  /** `term`, a name, with the type that the facts at `place` give it. */
  private asNarrowed(term: Term, place: Place): Term {
    const type = this.narrowed(term.expr, term.type, place);
    const valueTypes = { ...term.valueTypes };
    delete valueTypes[exprKey(term.expr)];
    return this.withValueType({ ...term, type, kind: kindOf(this.checker, type), valueTypes });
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
    this.noteAbsent(object);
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
    return this.elementAt(object, index, place);
  }

  /** The element of `object`, an array, a string or an object with that key, at `index`. */
  elementAt(object: Term, index: Term, place: Place): Term | undefined {
    const isString = object.kind === "string";
    const type = this.checker.getNonNullableType(object.type);
    const path = `${exprKey(object.expr)}[${exprKey(index.expr)}]`;
    const name = nameFor(this.elements, path, () => this.unused("element"));
    this.absent.add(name);
    this.noteAbsent(object);
    // `rows[0][1]` throws when there is no `rows[0]`.
    if (this.mayBeAbsent(object.expr) || [object, index].some((t) => this.mayThrow(t.expr))) {
      this.throwing.add(name);
    }
    this.reads.set(name, { object, index });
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

  /** The array and the index of the element that `name` stands for in a term. */
  elementNamed(name: string): ElementRead | undefined {
    return this.reads.get(name);
  }

  private readUnary(node: ts.PrefixUnaryExpression, place: Place): Term | undefined {
    const arg = this.read(node.operand, place);
    if (!arg) return undefined;
    switch (node.operator) {
      case ts.SyntaxKind.ExclamationToken:
        return this.term({ kind: "unary", op: "!", arg: arg.expr }, this.checker.getBooleanType(), [
          arg,
        ]);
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
    if (EQUALITY[kind]) return this.equality(op, left, right);
    const alike = left.kind === right.kind;
    const expr: Expr = { kind: "binary", op, left: left.expr, right: right.expr };
    const boolean = this.checker.getBooleanType();
    if (RELATIONAL[kind]) {
      if (!alike || (left.kind !== "number" && left.kind !== "string")) return undefined;
      return this.term(expr, boolean, [left, right]);
    }
    if (LOGICAL[kind]) {
      if (left.kind !== "boolean" || right.kind !== "boolean") return undefined;
      // `true || x` is true, and `false || x` is `x`. `x || true` is true if `x` doesn't throw.
      for (const [side, other] of [
        [left, right],
        [right, left],
      ]) {
        if (side.expr.kind !== "bool") continue;
        if (side.expr.value !== (op === "||")) return other;
        if (side === left || !this.mayThrow(left.expr)) return side;
      }
      return this.term(expr, boolean, [left, right]);
    }
    const adds = kind === ts.SyntaxKind.PlusToken && left.kind === "string";
    if (!alike || !(left.kind === "number" || adds)) return undefined;
    const type = adds ? this.checker.getStringType() : this.checker.getNumberType();
    return this.term(expr, type, [left, right]);
  }

  /** `left === right`, or another of the four operators; undefined when no fact can say it. */
  equality(op: BinaryOp, left: Term, right: Term): Term | undefined {
    const withNullish = left.kind === "nullish" || right.kind === "nullish";
    const alike = left.kind === right.kind;
    if (!withNullish && !(alike && COMPARED.has(left.kind))) return undefined;
    // `xs[7] === xs[9]` holds of two missing elements, and says of neither
    // that it is a number.
    if (left.mayBeMissing && right.mayBeMissing) return undefined;
    const boolean = this.checker.getBooleanType();
    const known = literalsEqual(left.expr, right.expr);
    if (known !== undefined) {
      const value = known === (op === "===" || op === "==");
      return this.term({ kind: "bool", value }, boolean, []);
    }
    const expr: Expr = { kind: "binary", op, left: left.expr, right: right.expr };
    return this.term(expr, boolean, [left, right]);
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
  // `forall` and `exists`
  // -------------------------------------------------------------------------

  /**
   * A `forall` or `exists`, under a name of its own: the prover has none. Two
   * that say the same of the same values have one name, so either proves the
   * other. The name lasts as long as the elements do: until an effect.
   */
  private readQuantifier(call: QuantifierCall, place: Place): Term | undefined {
    const { kind, body } = call;
    const bounds = rangeCall(this.checker, unwrap(call.over));
    const [over, elementType] = bounds
      ? [bounds.map((b) => this.read(b, place)), this.checker.getNumberType()]
      : this.readArray(call.over, place);
    if (!elementType || !over.every((t) => t !== undefined)) return undefined;
    if (bounds && over.some((t) => t.kind !== "number")) return undefined;
    if (!takesElement(this.checker, call.parameters[0], elementType)) return undefined;

    const parameters = call.parameters.map((p) => this.checker.getSymbolAtLocation(p));
    const of = (element: Term, index: Term | undefined, holds: Place["holds"]) => {
      const bound = new Map(place.bound);
      for (const [i, value] of [element, index].entries()) {
        const parameter = parameters[i];
        if (parameter) bound.set(parameter, value);
      }
      return this.condition(body, true, { ...place, bound, holds });
    };

    // What it says, in terms of names that depend only on how deep it is.
    const depth = place.bound?.size ?? 0;
    const value = this.unknownElement(over, elementType, `each${depth}`);
    const index = this.unknownIndex(over, `at${depth}`);
    const parts = of(value, index, place.holds);
    const read = parts.flatMap((part) => (part ? [part] : []));
    if (read.length === 0 || (kind === "exists" && read.length < parts.length)) return undefined;
    const says =
      read.length === parts.length
        ? read.map((part) => exprKey(part.expr)).join("&&")
        : `at ${body.pos}`; // like no other
    const what = `${kind}(${over.map((t) => exprKey(t.expr)).join()};${says})`;
    const name = nameFor(this.quantifiers, what, () => this.unused(kind));
    // `range` rejects a bound that is not finite. A part that is not read may do anything.
    if (
      bounds ||
      read.length < parts.length ||
      this.mayBeAbsent(over[0].expr) ||
      [...over, ...read].some((t) => this.mayThrow(t.expr))
    ) {
      this.throwing.add(name);
    }
    const variables = new Set([
      ...[...over, ...read].flatMap((t) => [...t.variables]),
      ...this.variablesIn(body),
    ]);
    return this.withValueType({
      ...this.term({ kind: "id", name }, this.checker.getBooleanType(), []),
      variables,
      readsObject: true,
      untilEffect: true,
      ...(kind === "forall" &&
        !bounds && { forEach: { array: over[0], takesIndex: parameters.length > 1, of } }),
    });
  }

  /** An array that is not of a class of its own, and the type of its elements. */
  private readArray(
    node: ts.Expression,
    place: Place
  ): readonly [ReadonlyArray<Term | undefined>, ts.Type | undefined] {
    const array = this.read(node, place);
    const type = array?.kind === "other" ? elementTypeOf(this.checker, array.type) : undefined;
    return [[array], type];
  }

  /** The variables that `node` names, whether or not a term can say how it uses them. */
  private variablesIn(node: ts.Node): ts.Symbol[] {
    const own = ts.isIdentifier(node) ? variableOf(this.checker, node) : undefined;
    const variables = own && this.variables.lasting(own) ? [own] : [];
    ts.forEachChild(node, (child) => void variables.push(...this.variablesIn(child)));
    return variables;
  }

  /** Has `term` the type that the elements of `array` have? */
  isElementOf(term: Term, array: Term): boolean {
    const type = elementTypeOf(this.checker, array.type);
    if (!type || kindOf(this.checker, type) !== term.kind) return false;
    return term.kind !== "other" || type === term.type;
  }

  /** Some element of `array`, no matter which: known only by its type, and it may be missing. */
  anyElement(array: Term): Term | undefined {
    const type = elementTypeOf(this.checker, array.type);
    return type && this.unknownElement([array], type, this.unused("each"));
  }

  /** The index of it. */
  anyIndex(array: Term): Term {
    return this.unknownIndex([array], this.unused("at"));
  }

  private unknownElement(over: readonly Term[], type: ts.Type, name: string): Term {
    const own = this.reserved(name);
    this.absent.add(own);
    return this.withValueType({
      ...this.term({ kind: "id", name: own }, type, over),
      readsObject: true,
      untilEffect: true,
      mayBeMissing: true,
    });
  }

  private unknownIndex(over: readonly Term[], name: string): Term {
    return this.term({ kind: "id", name: this.reserved(name) }, this.checker.getNumberType(), over);
  }

  /** `o!.n` reads a property of what may be `undefined`. */
  private noteAbsent({ expr, type }: Term): void {
    if (isNullable(type)) this.absent.add(exprKey(expr));
  }

  /**
   * May `variable` hold `undefined` where its type says otherwise? TypeScript
   * gives an element its type whether or not it is there, so a name that takes
   * its value from one (`const s = ss[0]`) is no surer than the element. The type
   * of a parameter is believed, as everywhere.
   */
  private isUnsure(variable: ts.Symbol): boolean {
    let isUnsure = this.unsure.get(variable);
    if (isUnsure === undefined) {
      this.unsure.set(variable, true); // until it is known: `const a = b, b = a`
      this.unsure.set(variable, (isUnsure = this.takesUnsureValue(variable)));
    }
    return isUnsure;
  }

  private takesUnsureValue(variable: ts.Symbol): boolean {
    const [declaration] = variable.declarations ?? [];
    // One that is assigned may be given anything.
    if (!declaration || this.variables.lasting(variable) !== "fixed") return true;
    if (ts.isBindingElement(declaration)) {
      if (declaration.initializer) return this.mayGiveNothing(declaration.initializer);
      const { parent: pattern, propertyName, name } = declaration;
      const key = propertyName ?? name;
      return (
        !ts.isObjectBindingPattern(pattern) ||
        !(ts.isIdentifier(key) || ts.isStringLiteral(key)) ||
        !this.declaresProperty(this.checker.getTypeAtLocation(pattern), key.text)
      );
    }
    if (!ts.isParameter(declaration) && !ts.isVariableDeclaration(declaration)) return true;
    const { initializer, parent } = declaration;
    // An array may have holes.
    if (ts.isVariableDeclarationList(parent) && ts.isForOfStatement(parent.parent)) return true;
    return initializer !== undefined && this.mayGiveNothing(initializer);
  }

  /** May `node` give `undefined` where its type says otherwise? What a function gives is believed. */
  private mayGiveNothing(node: ts.Expression): boolean {
    const e = unwrap(node);
    if (e !== node && isNullable(this.checker.getTypeAtLocation(e))) return true; // `x!`
    if (ts.isIdentifier(e)) {
      const variable = variableOf(this.checker, e);
      return variable !== undefined && !this.isGlobal(variable) && this.isUnsure(variable);
    }
    if (ts.isElementAccessExpression(e)) return true;
    if (ts.isPropertyAccessExpression(e)) {
      return !this.declaresProperty(this.checker.getTypeAtLocation(e.expression), e.name.text);
    }
    if (ts.isAwaitExpression(e)) return this.mayGiveNothing(e.expression);
    if (ts.isConditionalExpression(e)) {
      return this.mayGiveNothing(e.whenTrue) || this.mayGiveNothing(e.whenFalse);
    }
    if (!ts.isBinaryExpression(e) || !GIVES_A_SIDE.has(e.operatorToken.kind)) return false;
    // `a || b` and `a ?? b` give `a` only when it is there.
    const isAnd = e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    return this.mayGiveNothing(e.right) || (isAnd && this.mayGiveNothing(e.left));
  }

  /** Has `type` a property `name` of its own, and not only an index signature? */
  private declaresProperty(type: ts.Type, name: string): boolean {
    return (
      this.checker.getPropertyOfType(this.checker.getNonNullableType(type), name) !== undefined
    );
  }

  /**
   * May `expr` be `undefined` or `null`, so that reading a property of it throws?
   * With `ofCallee` it is part of the condition of a function that is called, which
   * believes the types of its parameters whatever the caller's names hold.
   */
  mayBeAbsent(expr: Expr, { ofCallee = false } = {}): boolean {
    const key = exprKey(expr);
    return this.absent.has(key) || (!ofCallee && this.unsureNames.has(key));
  }

  /**
   * Can evaluating `expr` throw? Reading a property of a missing element does,
   * and so do `range` and some of a string's methods (`s.repeat(-1)`).
   * `ofCallee` as in {@link mayBeAbsent}.
   */
  mayThrow(expr: Expr, options: { readonly ofCallee?: boolean } = {}): boolean {
    const mayThrow = (part: Expr): boolean => this.mayThrow(part, options);
    switch (expr.kind) {
      case "id":
        return this.throwing.has(expr.name);
      case "member":
        return this.mayBeAbsent(expr.object, options) || mayThrow(expr.object);
      case "call": {
        const { callee, args } = expr;
        if (args.some(mayThrow)) return true;
        if (callee.kind !== "member") return callee.kind !== "id" || callee.name === "BigInt";
        const { object, name } = callee;
        if (object.kind === "id" && NEVER_THROW.has(object.name)) return false;
        return !SAFE_ON_A_STRING.has(name) || this.mayBeAbsent(object, options) || mayThrow(object);
      }
      case "unary":
        return mayThrow(expr.arg);
      case "binary":
        return mayThrow(expr.left) || mayThrow(expr.right);
      case "cond":
        return [expr.test, expr.whenTrue, expr.whenFalse].some(mayThrow);
      default:
        return false;
    }
  }

  /** `name`, which no variable has now, and none will get. */
  private reserved(name: string): string {
    return nameFor(this.quantifiers, name, () => this.unused(name));
  }

  /**
   * What the length of an array always is: at least 0, so not `NaN`, and more
   * than 0 where the facts at a point say that it is not 0.
   */
  lengthOf(array: Term, holds: (predicate: string) => boolean): Term {
    const length = this.lengthTerm(array);
    const zero: Expr = { kind: "num", value: 0 };
    const isNotZero =
      holds(exprKey(length.expr)) || // `if (xs.length)`
      (["!==", "!="] as const).some(
        (op) =>
          holds(exprKey({ kind: "binary", op, left: length.expr, right: zero })) ||
          holds(exprKey({ kind: "binary", op, left: zero, right: length.expr }))
      );
    return this.compare(isNotZero ? ">" : ">=", length, this.zero());
  }

  private lengthTerm(array: Term): Term {
    const expr: Expr = { kind: "member", object: array.expr, name: "length" };
    return {
      ...this.term(expr, this.checker.getNumberType(), [array]),
      readsObject: true,
      untilEffect: true,
    };
  }

  private zero(): Term {
    return this.term({ kind: "num", value: 0 }, this.checker.getNumberType(), []);
  }

  private compare(op: BinaryOp, left: Term, right: Term): Term {
    const expr: Expr = { kind: "binary", op, left: left.expr, right: right.expr };
    return this.term(expr, this.checker.getBooleanType(), [left, right]);
  }

  /** What makes `index` the index of an element of `array`: an integer from 0 up to its length. */
  isIndexOf(index: Term, array: Term): readonly Term[] {
    const isInteger: Expr = {
      kind: "call",
      callee: { kind: "member", object: { kind: "id", name: "Number" }, name: "isInteger" },
      args: [index.expr],
    };
    const [variable] = index.expr.kind === "id" ? index.variables : [];
    const value = (variable && this.constant(variable)) ?? index.expr;
    const isLiteral = value.kind === "num" && Number.isInteger(value.value);
    return [
      ...(isLiteral ? [] : [this.term(isInteger, this.checker.getBooleanType(), [index])]),
      this.compare(">=", index, this.zero()),
      this.compare("<", index, this.lengthTerm(array)),
    ];
  }

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  /** `const MAX = 100`: a fact wherever `MAX` is, so it is looked up, not carried. */
  constant(variable: ts.Symbol): Expr | undefined {
    return this.constants.get(variable);
  }

  /** The value that `comptime(...)` has, when it is a literal. */
  builtValue(call: ts.CallExpression): Term | undefined {
    const value = this.constantValue(call);
    if (!value) return undefined;
    const literal = value.kind === "unary" ? value.arg : value;
    return this.term(value, this.typeOfLiteral(literal), []);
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

/** The global objects none of whose listed functions throws when given primitives. */
const NEVER_THROW: ReadonlySet<string> = new Set(["Math", "Number"]);

/** The methods of a string that throw for no primitive. */
const SAFE_ON_A_STRING: ReadonlySet<string> = new Set([
  ...["charAt", "charCodeAt", "endsWith", "includes", "indexOf", "lastIndexOf", "slice"],
  ...["startsWith", "substring", "toLowerCase", "toUpperCase", "trim", "trimEnd", "trimStart"],
]);

/** The parts of `condition` that must all be true, in the order of `Terms.condition`. */
export function partsOf(condition: ts.Expression): ts.Expression[] {
  const node = unwrap(condition);
  return ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ? [...partsOf(node.left), ...partsOf(node.right)]
    : [node];
}

/** Arithmetic that throws for some bigints. */
const DIVIDES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
]);

/**
 * As `Terms.mayThrow`, for a part of a callee's condition that no term has the
 * meaning of. It is about parameters of primitive types, which may be missing.
 */
export function mayThrowAsWritten(condition: ts.Expression): boolean {
  const node = unwrap(condition);
  if (ts.isIdentifier(node) || ts.isLiteralExpression(node) || ts.isTypeOfExpression(node)) {
    return false;
  }
  if (ts.isPrefixUnaryExpression(node)) return mayThrowAsWritten(node.operand);
  if (ts.isBinaryExpression(node)) {
    const { left, operatorToken, right } = node;
    const divides = DIVIDES.has(operatorToken.kind) && !ts.isNumericLiteral(unwrap(right));
    return divides || mayThrowAsWritten(left) || mayThrowAsWritten(right);
  }
  if (ts.isConditionalExpression(node)) {
    return [node.condition, node.whenTrue, node.whenFalse].some(mayThrowAsWritten);
  }
  if (ts.isCallExpression(node)) {
    const callee = unwrap(node.expression);
    const never =
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      NEVER_THROW.has(callee.expression.text);
    return !never || node.arguments.some(mayThrowAsWritten);
  }
  return ![
    ts.SyntaxKind.TrueKeyword,
    ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword,
  ].includes(node.kind);
}

/** Where an element was read from. */
interface ElementRead {
  readonly object: Term;
  readonly index: Term;
}

/** The name that `names` has for `key`, or a new one. */
function nameFor(names: Map<string, string>, key: string, make: () => string): string {
  let name = names.get(key);
  if (name === undefined) names.set(key, (name = make()));
  return name;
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
