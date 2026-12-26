/**
 * What is known at each point of a contract function's body (PEP-069 Wave 3,
 * BUILD-TIME ONLY).
 *
 * One walk from the top of the body down, carrying the facts that hold: a
 * branch taken (`if`, a ternary, a loop's condition), an early exit not taken,
 * a check that ran, a call that returned. A statement ends the facts about anything it can change
 * (`effects.ts`). Two rules keep that sound where the order things run in is
 * not the order they are written in:
 *
 * - After an `if`, only what holds on every path that gets there is kept.
 * - A loop, a `switch`, a `try` or a labelled statement starts each of its
 *   blocks, and ends, with the facts from before it that nothing inside it can
 *   end. So a second pass of a loop, or a `catch`, relies on nothing the first
 *   pass, or the `try`, undid.
 *
 * Facts never enter a nested function, which runs later.
 *
 * The facts are derived from the function as the user wrote it, through the
 * checker: safe because every statement read here is in the source before any
 * macro runs. A body another macro has replaced is not read at all.
 */

import * as ts from "typescript";
import {
  globalResolutionScope,
  isFrozenType,
  isSyntheticNode,
  recordCrossFileRead,
  type MacroContext,
  type TrustedFact,
  sourceTextOf,
} from "@typesugar/core";
import type { ContractLabelKind } from "../parser/contract-block.js";
import type { ContractCondition } from "../parser/predicate.js";
import { Effects, isUsing, type Changes } from "./effects.js";
import { exprKey, freeRoots, type Expr } from "./expr.js";
import {
  extractElementRefinements,
  extractParameterRefinements,
  type ElementRefinement,
  type ExtractTypeFactsOptions,
} from "./extract.js";
import { proveWithTrust, type ProofResult } from "./index.js";
import {
  callsBack,
  resolveCallee,
  usableSummary,
  type CalleeParameter,
  type CalleeSummary,
  type SummarisedFunction,
} from "./callee-summary.js";
import { trustOf, type FactSource, type TypeFact } from "./type-facts.js";
import { Terms, type ForEach, type Place, type Term } from "./terms.js";
import { kindOf, unwrap } from "./values.js";
import { FunctionVariables, type Variables } from "./variables.js";

/** Something known at a point, and what would end it. */
export interface Fact {
  readonly fact: TypeFact;
  readonly variables: ReadonlySet<ts.Symbol>;
  readonly untilEffect: boolean;
  /** Set when it is about every element of an array. */
  readonly forEach?: ElementFacts;
}

/** What is known of every element of an array, holes included. */
interface ElementFacts {
  readonly array: Term;
  /** What that says of `element`, which is one of them (at `index`, if that is known). */
  of(element: Term, index: Term | undefined, holds: Place["holds"]): readonly Fact[];
}

/** The facts at a point, by predicate; undefined where no path gets there. */
export type State = ReadonlyMap<string, Fact> | undefined;

/** A way out of the function that returns: `return e`, `return`, or the end. */
interface Exit {
  /** The value returned; undefined when nothing is known about it. */
  readonly value: Term | undefined;
  readonly state: ReadonlyMap<string, Fact>;
  /** Does nothing at all run between here and the function's caller? */
  readonly isLast: boolean;
}

/** A condition that held when it was checked, and what that relies on. */
export interface HeldCondition {
  readonly condition: ts.Expression;
  /** What a proof trusted, when the check was removed or guarded. Empty when it ran. */
  readonly trusts: readonly TrustedFact[];
}

/** A proof about the code of a function. */
export interface BodyProof extends ProofResult {
  /**
   * The parameters with a frozen type that a `forall` was proven from. Code that
   * isn't type-checked can pass one that isn't frozen, so the loop is skipped only
   * when each of them is: the check is guarded, not removed. The same `forall`
   * again, with nothing run in between, is proven by the first and needs no guard.
   */
  readonly guards?: readonly ts.ParameterDeclaration[];
}

export interface BodyHooks {
  readonly labelKind: ContractLabelKind;
  /**
   * An `assert:` block was reached. Decides what each of its conditions
   * becomes, with `prove` to try each, and returns those that hold after it.
   */
  assertion(
    block: ts.LabeledStatement,
    prove: (condition: ts.Expression, held: readonly HeldCondition[]) => BodyProof | undefined
  ): readonly HeldCondition[];
  /** Does this build check, or prove, every `ensures:` condition? */
  areEnsuresChecked(): boolean;
}

type ContractFunction = SummarisedFunction;

/**
 * The walk of one contract function's body. `call-sites.ts` extends it to a
 * whole file: there `root` is the file, and there is no `fn`.
 */
export class BodyFacts {
  protected readonly checker: ts.TypeChecker;
  protected readonly effects: Effects;
  private readonly isAsync: boolean;
  /** Undefined when a macro may hide another way out. */
  private exits: Exit[] | undefined = [];

  protected constructor(
    protected readonly ctx: MacroContext,
    private readonly root: ts.Block | ts.SourceFile,
    protected readonly variables: Variables,
    protected readonly terms: Terms,
    protected readonly hooks: BodyHooks,
    private readonly fn?: ContractFunction
  ) {
    this.checker = ctx.typeChecker;
    this.effects = new Effects(ctx, root, variables, hooks.labelKind);
    this.isAsync = ((fn && ts.getModifiers(fn)) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.AsyncKeyword
    );
  }

  /** What the types of the parameters say. */
  private entry: ReadonlyMap<string, Fact> = new Map();

  /**
   * The body of `fn`, to {@link walk}. Undefined when it can't be read: made or changed by
   * another macro, able to assign its variables by other means (`eval`), or in
   * a file whose operators may run a typeclass instance's methods.
   */
  static read(ctx: MacroContext, fn: ContractFunction, hooks: BodyHooks): BodyFacts | undefined {
    const { body } = fn;
    if (!body || isSyntheticNode(body) || ts.getOriginalNode(body) !== body) return undefined;
    // `fn` may be a copy with the same body; the checker knows the original.
    const written = body.parent as ContractFunction | undefined;
    if (!written || isSyntheticNode(written) || written.body !== body) return undefined;
    if (operatorsMayDispatch(ctx)) return undefined;
    const variables = FunctionVariables.of(ctx.typeChecker, written);
    if (!variables) return undefined;
    const parameters = written.parameters.flatMap((p) => {
      const symbol = ts.isIdentifier(p.name) && ctx.typeChecker.getSymbolAtLocation(p.name);
      return symbol ? [symbol] : [];
    });
    const terms = new Terms(ctx, variables, parameters);
    const facts = new BodyFacts(ctx, body, variables, terms, hooks, written);
    facts.entry = facts.entryFacts(written);
    return facts;
  }

  // -------------------------------------------------------------------------
  // Proving
  // -------------------------------------------------------------------------

  /** Prove a precondition from the types of the parameters. */
  provePrecondition(condition: ts.Expression): BodyProof | undefined {
    const place: Place = { outside: this.root, holds: (predicate) => this.entry.has(predicate) };
    return this.prove(this.terms.condition(condition, true, place), this.entry);
  }

  /** Prove a postcondition at every exit, or say nothing. */
  provePostcondition(
    condition: ContractCondition,
    resultName: string | undefined
  ): BodyProof | undefined {
    if (!this.exits?.length) return undefined;
    const proofs: BodyProof[] = [];
    for (const { value, state, isLast } of this.exits) {
      const place: Place = {
        outside: this.root,
        holds: (predicate) => state.has(predicate),
        ...(resultName === undefined ? {} : { result: { name: resultName, value } }),
      };
      const goal = this.terms.condition(condition.expression, true, place);
      const settled = isLast && !this.isAsync;
      if (!settled && !goal.every((term) => term && this.isFixed(term))) return undefined;
      const here = this.prove(goal, state);
      if (!here) return undefined;
      proofs.push(here);
    }
    return together(proofs);
  }

  /** Is `term` the same whenever it is read? */
  private isFixed(term: Term): boolean {
    return (
      !term.untilEffect && [...term.variables].every((v) => this.variables.lasting(v) === "fixed")
    );
  }

  protected prove(
    goal: ReadonlyArray<Term | undefined>,
    state: ReadonlyMap<string, Fact>
  ): BodyProof | undefined {
    const terms = goal.flatMap((term) => (term ? [term] : []));
    if (terms.length === 0 || terms.length < goal.length) return undefined;
    const plain = terms.filter((term) => !term.forEach);
    const proofs = [
      ...(plain.length > 0 ? [this.provePlain(plain, state)] : []),
      ...terms.flatMap((term) =>
        term.forEach
          ? [this.provePlain([term], state) ?? this.proveForEach(term.forEach, state)]
          : []
      ),
    ];
    return proofs.every((proof) => proof !== undefined) ? together(proofs) : undefined;
  }

  private provePlain(
    terms: readonly Term[],
    state: ReadonlyMap<string, Fact>
  ): ProofResult | undefined {
    return follows(
      terms.map((t) => t.expr).reduce(and),
      this.relevant(terms, this.withElementsOf(terms, state)),
      (expr) => this.terms.mayThrow(expr)
    );
  }

  /**
   * Prove a `forall` for an element known only by the array's type and by what
   * is known of every element: then it is true of each.
   */
  private proveForEach(
    { array, takesIndex, of }: ForEach,
    state: ReadonlyMap<string, Fact>
  ): BodyProof | undefined {
    // `forall(rows[0], ...)` throws when there is no `rows[0]`, unless another did not.
    const mayThrow = this.terms.mayBeAbsent(array.expr) || this.terms.mayThrow(array.expr);
    if (mayThrow && !this.isAboutElementsOf(state, array)) return undefined;
    const element = this.terms.anyElement(array);
    if (!element) return undefined;
    const index = this.terms.anyIndex(array);
    const known = new Map(state);
    if (takesIndex) {
      for (const term of this.terms.isIndexOf(index, array))
        this.add(known, this.byDefinition(term));
    }
    for (const fact of this.elementFacts(state, array, element, index)) this.add(known, fact);
    const proof = this.prove(
      of(element, index, (predicate) => known.has(predicate)),
      known
    );
    return proof && { ...proof, guards: this.frozenParameters(proof.trusts) };
  }

  /** The parameters of the function whose frozen type gave a fact in `trusts`. */
  private frozenParameters(trusts: readonly TrustedFact[] = []): ts.ParameterDeclaration[] {
    const named = new Set(trusts.flatMap((t) => (FROM_A_TYPE.has(t.source) ? [t.variable] : [])));
    return [...(this.fn?.parameters ?? [])].filter(
      ({ name }) =>
        ts.isIdentifier(name) &&
        named.has(name.text) &&
        isFrozenType(this.checker.getTypeAtLocation(name))
    );
  }

  /** `state` with what it says of the elements that `terms` read, where they are in bounds. */
  private withElementsOf(
    terms: readonly Term[],
    state: ReadonlyMap<string, Fact>
  ): ReadonlyMap<string, Fact> {
    const known = new Map(state);
    for (const name of new Set(terms.flatMap((term) => [...freeRoots(term.expr)]))) {
      const read = this.terms.elementNamed(name);
      if (!read || !this.isAboutElementsOf(state, read.object)) continue;
      const { object: array, index } = read;
      const holds = (predicate: string): boolean => state.has(predicate);
      const here = new Map(state);
      this.add(here, this.byDefinition(this.terms.lengthOf(array, holds)));
      const isInBounds = this.prove(this.terms.isIndexOf(index, array), here);
      const element = isInBounds && this.terms.elementAt(array, index, { holds });
      if (!element) continue;
      for (const { fact, ...rest } of this.elementFacts(state, array, element, index)) {
        const trusts = [...trustOf(fact), ...(isInBounds.trusts ?? [])];
        this.add(known, { ...rest, fact: { ...fact, trusts } });
      }
    }
    return known;
  }

  private isAboutElementsOf(state: ReadonlyMap<string, Fact>, array: Term): boolean {
    const key = exprKey(array.expr);
    return [...state.values()].some((f) => f.forEach && exprKey(f.forEach.array.expr) === key);
  }

  /** What `state` says of `element`, one of `array`'s. */
  private elementFacts(
    state: ReadonlyMap<string, Fact>,
    array: Term,
    element: Term,
    index: Term | undefined
  ): Fact[] {
    const key = exprKey(array.expr);
    const holds = (predicate: string): boolean => state.has(predicate);
    return [...state.values()].flatMap(({ forEach }) =>
      forEach && exprKey(forEach.array.expr) === key ? forEach.of(element, index, holds) : []
    );
  }

  /** The facts connected to the goal through the variables they share. */
  protected relevant(goal: readonly Term[], state: ReadonlyMap<string, Fact>): TypeFact[] {
    const about = new Set(goal.flatMap((term) => [...term.variables]));
    const chosen = new Set<Fact>();
    for (let before = -1; before < chosen.size; ) {
      before = chosen.size;
      for (const fact of state.values()) {
        if (chosen.has(fact) || ![...fact.variables].some((v) => about.has(v))) continue;
        chosen.add(fact);
        for (const v of fact.variables) about.add(v);
      }
    }
    return [...[...chosen].map((c) => c.fact), ...this.constantsOf(about)];
  }

  /** `MAX === 100` for each of `variables` that is a constant. */
  protected constantsOf(variables: Iterable<ts.Symbol>): TypeFact[] {
    return [...variables].flatMap((variable) => {
      const value = this.terms.constant(variable);
      if (!value) return [];
      const name = this.terms.nameOf(variable);
      const is: Expr = {
        kind: "binary",
        op: "===",
        left: { kind: "id", name },
        right: value,
      };
      return [bodyFact(name, is, `${variable.name} === ${exprKey(value)}`, false, [])];
    });
  }

  // -------------------------------------------------------------------------
  // Facts
  // -------------------------------------------------------------------------

  /** `state` with what `condition` being `truth` says, less what evaluating it ends. */
  protected assume(
    state: State,
    condition: ts.Expression,
    truth: boolean,
    { trusts = [], place }: { trusts?: readonly TrustedFact[]; place?: Place } = {}
  ): State {
    if (!state) return undefined;
    const next = new Map(state);
    const here: Place = { ...place, holds: (predicate) => state.has(predicate) };
    const text = sourceTextOf(condition);
    for (const term of this.terms.condition(condition, truth, here)) {
      if (!term || term.variables.size === 0) continue;
      this.add(next, this.factOf(term, truth ? text : `!(${text})`, trusts));
    }
    return this.without(next, this.effects.of(condition));
  }

  /** A fact known already stays: it relies on less. */
  protected add(state: Map<string, Fact>, fact: Fact): void {
    if (!state.has(fact.fact.predicate)) state.set(fact.fact.predicate, fact);
  }

  /** `term`, which is true whatever the code does. */
  private byDefinition(term: Term): Fact {
    const { fact, ...rest } = this.factOf(term, "", []);
    return { ...rest, fact: { ...fact, trusts: [] } };
  }

  /** `term` as a fact from the code itself. `shown` is the condition as it is written. */
  protected factOf(term: Term, shown: string, trusts: readonly TrustedFact[]): Fact {
    const [variable] = term.variables;
    const { forEach } = term;
    return {
      fact: bodyFact(
        this.terms.nameOf(variable),
        term.expr,
        shown,
        term.readsObject,
        trusts,
        term.valueTypes
      ),
      variables: term.variables,
      untilEffect: term.untilEffect,
      ...(forEach && {
        forEach: {
          array: forEach.array,
          of: (element, index, holds) =>
            forEach.of(element, index, holds).flatMap((part) =>
              // It relies on the `forall`, which read the array.
              part?.variables.size
                ? [this.factOf({ ...part, readsObject: true }, shown, trusts)]
                : []
            ),
        },
      }),
    };
  }

  protected without(state: State, changes: Changes): State {
    if (!state || (!changes.effect && changes.variables.size === 0)) return state;
    return new Map(
      [...state].filter(
        ([, fact]) =>
          !(changes.effect && fact.untilEffect) &&
          ![...fact.variables].some((v) => changes.variables.has(v))
      )
    );
  }

  /** What holds on both of two paths that meet. */
  protected join(a: State, b: State): State {
    if (!a || !b) return a ?? b;
    const out = new Map<string, Fact>();
    for (const [key, fact] of a) {
      const other = b.get(key);
      if (other === fact) out.set(key, fact);
      else if (other) out.set(key, { ...fact, fact: relyingOnBoth(fact.fact, other.fact) });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // The walk
  // -------------------------------------------------------------------------

  /** What the parameters' types say when the function is entered. */
  protected entryFacts(
    fn: ts.SignatureDeclaration,
    options?: ExtractTypeFactsOptions
  ): ReadonlyMap<string, Fact> {
    const facts = new Map<string, Fact>();
    for (const { parameter, name, facts: stated } of extractParameterRefinements(
      this.ctx,
      fn,
      options
    )) {
      const symbol = this.checker.getSymbolAtLocation(parameter.name);
      // The facts are text about `name`: usable only where terms call it that.
      if (!symbol || !this.variables.lasting(symbol) || this.terms.nameOf(symbol) !== name) {
        continue;
      }
      for (const fact of stated) {
        this.add(facts, { fact, variables: new Set([symbol]), untilEffect: false });
      }
    }
    for (const refined of extractElementRefinements(this.ctx, fn, options)) {
      const fact = this.elementsOf(refined);
      if (fact) this.add(facts, fact);
    }
    return facts;
  }

  /** `v: Vec<Positive, 3>` as a fact about every element of `v`. */
  private elementsOf({ parameter, type, facts }: ElementRefinement): Fact | undefined {
    const array = this.terms.read(parameter.name as ts.Identifier);
    if (!array) return undefined;
    const variable = parameter.name.getText();
    const of: ElementFacts["of"] = ({ expr, variables, untilEffect }) => {
      if (expr.kind !== "id") return [];
      const named = [...variables].find((v) => this.terms.nameOf(v) === expr.name);
      const shown = facts(named?.name ?? "element");
      return facts(expr.name).map((fact, i) => {
        const { predicate } = shown[i];
        const trusts: TrustedFact[] = [
          { source: "refined-element", variable, type, predicate },
          { source: "object-state", predicate },
        ];
        return {
          fact: { ...fact, source: "refined-element", trusts },
          variables,
          untilEffect,
        };
      });
    };
    return {
      // As a predicate it says nothing: `each` is a name that no condition has.
      fact: { variable, predicate: this.terms.unused("each"), trusts: [] },
      variables: array.variables,
      // The array is frozen, and its elements are primitives.
      untilEffect: false,
      forEach: { array, of },
    };
  }

  /** Read the body. `preconditions` are the conditions checked before it starts. */
  walk(preconditions: readonly HeldCondition[]): void {
    const { fn } = this;
    let state: State = this.entry;
    // A precondition runs outside the body, so a name the body declares
    // (`var n`) is another variable there.
    const place: Place = { outside: this.root };
    for (const { condition, trusts } of preconditions) {
      state = this.assume(state, condition, true, { trusts, place });
    }
    for (const { condition } of preconditions) {
      state = this.without(state, this.effects.of(condition));
    }

    const end = this.statements(this.root.statements, state, true);
    // The binder knows about `while (true)`; it can only be right that the end
    // is out of reach.
    if (end && fn && fn.flags & ts.NodeFlags.HasImplicitReturn) {
      this.exits?.push({ value: this.undefinedValue(), state: end, isLast: true });
    }
    if (this.effects.of(this.root).mayReturn) this.exits = undefined;
  }

  private undefinedValue(): Term {
    return {
      expr: { kind: "nullish", value: "undefined" },
      kind: "nullish",
      type: this.checker.getUndefinedType(),
      variables: new Set(),
      readsObject: false,
      untilEffect: false,
      mayBeMissing: false,
      valueTypes: {},
    };
  }

  /**
   * The state after `statements`. `isLast`: does a `return` among them run
   * nothing more before the function's caller goes on?
   */
  protected statements(statements: readonly ts.Statement[], before: State, isLast: boolean): State {
    let state = before;
    // `using x` disposes of `x` when the block ends, however it ends.
    const disposes = statements.some(declaresUsing);
    for (const statement of statements) {
      state = this.statement(statement, state, isLast && !disposes);
    }
    return disposes ? this.without(state, EFFECT) : state;
  }

  protected statement(s: ts.Statement, state: State, isLast: boolean): State {
    if (!state) return undefined; // no path gets here
    if (ts.isBlock(s)) return this.statements(s.statements, state, isLast);
    if (ts.isIfStatement(s)) {
      const taken = this.assume(state, s.expression, true);
      const other = this.assume(state, s.expression, false);
      return this.join(
        this.statement(s.thenStatement, taken, isLast),
        s.elseStatement ? this.statement(s.elseStatement, other, isLast) : other
      );
    }
    if (ts.isReturnStatement(s)) {
      if (s.expression) this.exit(s.expression, state, isLast);
      else this.exits?.push({ value: this.undefinedValue(), state, isLast });
      return undefined;
    }
    if (ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) {
      return undefined;
    }
    if (ts.isLabeledStatement(s)) {
      const kind = this.hooks.labelKind(s.label.text);
      if (kind === "assert") return this.assertion(s, state);
      if (kind) return state; // checked around the body, not in it
      if (this.ctx.labelBinding(s.label.text)) return this.without(state, this.effects.of(s));
    }
    if (
      ts.isIterationStatement(s, false) ||
      ts.isSwitchStatement(s) ||
      ts.isTryStatement(s) ||
      ts.isLabeledStatement(s)
    ) {
      const base = this.without(state, this.effects.of(s));
      this.blocksOf(s, state, base, isLast);
      return base;
    }
    const changes = this.effects.of(s);
    const after = this.without(state, changes);
    // A macro in the statement may put another in its place.
    return ts.isVariableStatement(s) && !changes.mayReturn ? this.afterCalls(s, after) : after;
  }

  // -------------------------------------------------------------------------
  // What a callee promises
  // -------------------------------------------------------------------------

  /** `state` with what the functions called in `const y = f(a)` promise about `y`. */
  private afterCalls({ declarationList }: ts.VariableStatement, state: State): State {
    const isConst = (declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    if (!state || !isConst) return state;
    const next = new Map(state);
    for (const { name, initializer } of declarationList.declarations) {
      if (!initializer || !ts.isIdentifier(name)) continue;
      for (const fact of this.promised(name, unwrap(initializer))) {
        if (!next.has(fact.fact.predicate)) next.set(fact.fact.predicate, fact);
      }
    }
    return next;
  }

  /**
   * The facts `const <name> = <value>` gives when `value` is a call of a
   * function with a summary, or `await` of one. They hold as long as the names
   * do: `name` is a `const`, and an argument a literal or a name nothing assigns
   * (not a `let`: in `f(n, (n = 5))` the function had the old `n`).
   */
  private promised(name: ts.Identifier, value: ts.Expression): Fact[] {
    const isAwaited = ts.isAwaitExpression(value);
    const call = isAwaited ? unwrap(value.expression) : value;
    if (!ts.isCallExpression(call) || ts.isOptionalChain(call)) return [];
    const { program, sourceFile } = this.ctx;
    const callee = resolveCallee(program, unwrap(call.expression));
    const summary =
      callee && usableSummary(program, callee, sourceFile, () => this.hooks.areEnsuresChecked());
    if (!summary || summary.isAwaited !== isAwaited) return [];
    if (this.fn && callsBack(program, summary.declaration, this.fn)) return [];

    const names = this.argumentsOf(call, summary.parameters);
    const result = this.terms.read(name);
    names.set("result", result?.kind === summary.result ? result : undefined);

    const facts = summary.conditions.flatMap(({ expression, written }) =>
      this.terms.condition(expression, true, { names }).flatMap((term) => {
        if (!term || term.variables.size === 0) return [];
        const trust: TrustedFact = {
          source: "callee-ensures",
          variable: name.text,
          predicate: this.terms.show(term.expr),
          callee: trusted(summary, written),
        };
        const [variable] = term.variables;
        const fact: TypeFact = {
          variable: this.terms.nameOf(variable),
          predicate: exprKey(term.expr),
          valueTypes: term.valueTypes,
          source: "callee-ensures",
          trusts: [trust],
        };
        return [{ fact, variables: term.variables, untilEffect: term.untilEffect }];
      })
    );
    if (facts.length > 0) {
      recordCrossFileRead(program, summary.declaration.getSourceFile(), "used");
    }
    return facts;
  }

  /** What each parameter's name stands for in a condition, given the arguments of `call`. */
  protected argumentsOf(
    call: ts.CallExpression,
    parameters: ReadonlyArray<CalleeParameter | undefined>
  ): Map<string, Term | undefined> {
    const names = new Map<string, Term | undefined>();
    const spread = call.arguments.findIndex(ts.isSpreadElement);
    parameters.forEach((parameter, i) => {
      if (!parameter) return;
      const argument = spread === -1 || i < spread ? call.arguments[i] : undefined;
      const term = argument && this.stable(argument);
      // One that may be undefined is of another kind: the default may be used.
      names.set(parameter.name, term?.kind === parameter.kind ? term : undefined);
    });
    return names;
  }

  /**
   * The value of an argument that is a literal, or a name that always has it.
   * Its kind is the declared one: a type narrowed on the way to the call may be
   * out of date.
   */
  protected stable(argument: ts.Expression): Term | undefined {
    const node = unwrap(argument);
    const term = this.terms.read(node);
    const isNegative =
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(unwrap(node.operand));
    const isPlain = ts.isIdentifier(node) || ts.isLiteralExpression(node) || isNegative;
    const isBoolean =
      node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
    if (!term || !(isPlain || isBoolean) || !this.isFixed(term)) return undefined;
    const isDeclared = [...term.variables].every(
      (v) => kindOf(this.checker, this.checker.getTypeOfSymbol(v)) === term.kind
    );
    return isDeclared ? term : undefined;
  }

  /**
   * Walk each block of a statement whose blocks may run in another order, or
   * again. `base` is what of `before` nothing in the statement can end.
   */
  protected blocksOf(
    s: ts.IterationStatement | ts.SwitchStatement | ts.TryStatement | ts.LabeledStatement,
    before: ReadonlyMap<string, Fact>,
    base: State,
    isLast: boolean
  ): void {
    if (ts.isTryStatement(s)) {
      const throughFinally = isLast && !s.finallyBlock;
      this.statement(s.tryBlock, base, throughFinally);
      if (s.catchClause) this.statement(s.catchClause.block, base, throughFinally);
      if (s.finallyBlock) this.statement(s.finallyBlock, base, isLast);
    } else if (ts.isSwitchStatement(s)) {
      // The clauses share a scope: `using x` in one is disposed of after any later one.
      const disposes = s.caseBlock.clauses.some((c) => c.statements.some(declaresUsing));
      for (const clause of s.caseBlock.clauses) {
        this.statements(clause.statements, base, isLast && !disposes);
      }
    } else if (ts.isWhileStatement(s)) {
      this.statement(s.statement, this.assume(base, s.expression, true), isLast);
    } else if (ts.isForStatement(s)) {
      const start = s.condition ? this.assume(base, s.condition, true) : base;
      this.statement(s.statement, start, isLast && !disposesOf(s.initializer));
    } else if (ts.isForOfStatement(s)) {
      // Returning closes the iterator, which runs its code.
      const closes = s.awaitModifier !== undefined || !this.effects.iteratesQuietly(s.expression);
      const start = this.withLoopElement(s, before, base);
      this.statement(s.statement, start, isLast && !closes && !disposesOf(s.initializer));
    } else {
      this.statement(s.statement, base, isLast);
    }
  }

  /**
   * `base` with what is known of every element of `xs`, for the `x` of
   * `for (const x of xs)`. Nothing in the loop's body may end it, or the next
   * pass would rely on it wrongly. That an array's iterator gives its elements,
   * and does nothing else, is trusted: `object-state` in the guide.
   */
  private withLoopElement(
    { initializer, expression, statement, awaitModifier }: ts.ForOfStatement,
    before: ReadonlyMap<string, Fact>,
    base: State
  ): State {
    if (!base || awaitModifier || !ts.isVariableDeclarationList(initializer)) return base;
    const [{ name }] = initializer.declarations;
    if (!ts.isIdentifier(name)) return base;
    // The initializer too: `for (var m of xs)` may assign an `m` the `forall` uses.
    const during = [initializer, expression, statement].reduce<State>(
      (state, part) => this.without(state, this.effects.of(part, { trustsArrays: true })),
      before
    );
    const array = during && this.terms.read(expression, { holds: (p) => during.has(p) });
    const element = this.terms.read(name);
    if (!during || !array || !element || !this.terms.isElementOf(element, array)) return base;
    const next = new Map(base);
    for (const fact of this.elementFacts(during, array, element, undefined)) this.add(next, fact);
    return next;
  }

  /** `return expression`: one exit for each arm of a ternary. */
  private exit(expression: ts.Expression, state: State, isLast: boolean): void {
    const e = unwrap(expression);
    if (ts.isConditionalExpression(e)) {
      this.exit(e.whenTrue, this.assume(state, e.condition, true), isLast);
      this.exit(e.whenFalse, this.assume(state, e.condition, false), isLast);
      return;
    }
    const changes = this.effects.of(e);
    const after = this.without(state, changes);
    if (!after) return;
    const isKnown = !changes.effect && changes.variables.size === 0;
    const value = isKnown
      ? this.terms.read(e, { holds: (predicate) => after.has(predicate) })
      : undefined;
    // An `async` function's result is what the value resolves to.
    const isResult = !this.isAsync || (value !== undefined && value.kind !== "other");
    this.exits?.push({ value: isResult ? value : undefined, state: after, isLast });
  }

  private assertion(block: ts.LabeledStatement, state: ReadonlyMap<string, Fact>): State {
    const after = (held: readonly HeldCondition[]): State =>
      held.reduce<State>((s, h) => this.assume(s, h.condition, true, { trusts: h.trusts }), state);
    const held = this.hooks.assertion(block, (condition, soFar) => {
      const known = after(soFar) ?? state;
      const place: Place = { holds: (predicate) => known.has(predicate) };
      return this.prove(this.terms.condition(condition, true, place), known);
    });
    return this.without(after(held), this.effects.of(block.statement));
  }
}

/**
 * May `a === b` in this file mean something else? That takes an operator
 * typeclass the file activates or declares. Looking at the operands is not
 * enough: `number & { brand }` may have an instance, and TypeScript calls
 * `v * w` a number whatever the method that replaces it returns.
 */
export function operatorsMayDispatch(ctx: MacroContext): boolean {
  const { fileName } = ctx.sourceFile;
  return (
    globalResolutionScope.getActivatedOperatorSyntax(fileName).size > 0 ||
    globalResolutionScope.getDefinedTypeclasses(fileName).size > 0
  );
}

/** Whose promise it is, and where to find what became of its check. */
function trusted(
  { name, published }: CalleeSummary,
  written: ts.Expression | undefined
): TrustedFact["callee"] {
  if (published) {
    const { package: from, status, assumes } = published;
    return { name, ...(from && { package: from }), status, assumes };
  }
  const file = written!.getSourceFile();
  return { name, condition: { file: file.fileName, start: written!.getStart(file) } };
}

export const declaresUsing = (s: ts.Statement): boolean =>
  ts.isVariableStatement(s) && isUsing(s.declarationList);

/** Does a loop with `initializer` dispose of a resource when it is left? */
const disposesOf = (initializer: ts.ForInitializer | undefined): boolean =>
  initializer !== undefined && ts.isVariableDeclarationList(initializer) && isUsing(initializer);

const EFFECT: Changes = { variables: new Set(), effect: true, mayReturn: false };

const and = (left: Expr, right: Expr): Expr => ({ kind: "binary", op: "&&", left, right });

/**
 * Prove `goal` from `facts`. One side of an `||` is enough, but the right one
 * only where reading the left, which comes first, can't throw.
 */
function follows(
  goal: Expr,
  facts: TypeFact[],
  mayThrow: (expr: Expr) => boolean
): ProofResult | undefined {
  const proof = proveWithTrust(exprKey(goal), facts);
  if (proof.proven) return proof;
  if (goal.kind !== "binary") return undefined;
  if (goal.op === "||") {
    const left = follows(goal.left, facts, mayThrow);
    return left ?? (mayThrow(goal.left) ? undefined : follows(goal.right, facts, mayThrow));
  }
  if (goal.op !== "&&") return undefined;
  const left = follows(goal.left, facts, mayThrow);
  const right = left && follows(goal.right, facts, mayThrow);
  return right && together([left, right]);
}

/** A fact from the code itself. `shown` is the condition as it is written. */
function bodyFact(
  variable: string,
  expr: Expr,
  shown: string,
  readsObject: boolean,
  trusts: readonly TrustedFact[],
  valueTypes: Term["valueTypes"] = {}
): TypeFact {
  return {
    variable,
    predicate: exprKey(expr),
    valueTypes,
    source: "body",
    trusts: [
      { source: "body", predicate: shown },
      ...(readsObject ? [{ source: "object-state", predicate: shown }] : []),
      ...trusts,
    ],
  };
}

/** One fact found on two paths relies on whatever either path did. */
function relyingOnBoth(a: TypeFact, b: TypeFact): TypeFact {
  return { ...a, trusts: withoutRepeats([...trustOf(a), ...trustOf(b)]) };
}

/** The sources of the facts that a parameter's type gives. */
const FROM_A_TYPE: ReadonlySet<string> = new Set<FactSource>([
  "refined-parameter",
  "refined-element",
]);

/** One proof of all that `proofs` prove. */
function together(proofs: readonly BodyProof[]): BodyProof {
  return {
    ...proofs[0],
    trusts: withoutRepeats(proofs.flatMap((proof) => proof.trusts ?? [])),
    guards: [...new Set(proofs.flatMap((proof) => proof.guards ?? []))],
  };
}

const withoutRepeats = (trusts: readonly TrustedFact[]): TrustedFact[] => [
  ...new Map(trusts.map((trust) => [JSON.stringify(trust), trust])).values(),
];
