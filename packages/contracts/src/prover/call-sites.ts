/**
 * What the calls in a file do about the `requires` of the functions they call
 * (PEP-069 Wave 6, BUILD-TIME ONLY).
 *
 * The file is walked as the body of a contract function is (`body-facts.ts`),
 * and at each call the callee's conditions are asked of what is known there. A
 * condition that contradicts it is broken each time the call runs.
 *
 * This finds errors and removes nothing, so the doubts go the other way here: a
 * false error on correct code is the fault to avoid. So a condition counts as
 * broken only when it can't be true, and nothing is said of a call that no path
 * reaches, or where what is known contradicts itself: such code doesn't run.
 *
 * - An expression is read with the facts that hold through the whole statement.
 * - A nested function runs later, and any number of times, so it has the facts
 *   about names that nothing assigns, and those that its own parameters give.
 *   One that is hoisted may run from the start of its block.
 * - Code a macro may rewrite is not walked: its calls are unknown.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derived from the
 * source as the user wrote it, before any macro in the file expands.
 */

import * as ts from "typescript";
import {
  isInOptedOutScope,
  recordCrossFileRead,
  type ContractCallRecord,
  type MacroContext,
  type TrustedFact,
} from "@typesugar/core";
import { shouldEmitCheck } from "../config.js";
import { parseContractBlocks, type ContractLabelKind } from "../parser/contract-block.js";
import { extractConditionsFromBlock } from "../parser/predicate.js";
import { BodyFacts, declaresUsing, operatorsMayDispatch, type State } from "./body-facts.js";
import {
  blockKindsIn,
  mayBeRewritten,
  requiresOf,
  resolveCallee,
  type CalleeRequires,
  type RequiredCondition,
  type SummarisedFunction,
} from "./callee-summary.js";
import { contradict, neededFor } from "./contradiction.js";
import type { Changes } from "./effects.js";
import { exprKey, parsePredicate } from "./expr.js";
import { mayThrowAsWritten, partsOf, Terms, type Place, type Term } from "./terms.js";
import { trustOf, type TypeFact } from "./type-facts.js";
import { unwrap } from "./values.js";
import { FileVariables, variableOf } from "./variables.js";

/** A call of a function that has a `requires`. */
export interface CallSite {
  readonly call: ts.CallExpression;
  readonly declaration: SummarisedFunction;
  readonly requires: CalleeRequires;
  /** One for each condition in `requires`, in order. */
  readonly verdicts: readonly Verdict[];
}

export interface Verdict {
  readonly condition: RequiredCondition;
  readonly outcome: ContractCallRecord["outcome"];
  /** May the call run at all, as far as this can tell? */
  readonly isReached: boolean;
  /** For a broken condition, what makes it false: the arguments, and the facts used. */
  readonly because: readonly string[];
  /** For a broken condition, what those facts rely on. */
  readonly trusts: readonly TrustedFact[];
}

/** Every call in `ctx.sourceFile` of a function whose `requires` can be read. */
export function callSitesIn(ctx: MacroContext): readonly CallSite[] {
  const { sourceFile, program, typeChecker } = ctx;
  const sites = new Map<ts.CallExpression, CallSite>();
  const find = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const declaration = resolveCallee(program, unwrap(node.expression));
      const requires = declaration && requiresOf(program, declaration);
      if (declaration) {
        // Judge the call again when the function requires something else, or starts to.
        recordCrossFileRead(program, declaration.getSourceFile(), requires ? "used" : "seen");
      } else {
        // Or when what it calls becomes a function whose contract can be read.
        const callee = unwrap(node.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
        const called = ts.isIdentifier(name) ? variableOf(typeChecker, name) : undefined;
        for (const d of called?.declarations ?? []) {
          recordCrossFileRead(program, d.getSourceFile(), "seen");
        }
      }
      if (requires) {
        const verdicts = requires.conditions.map((condition) => notReached(condition));
        sites.set(node, { call: node, declaration, requires, verdicts });
      }
    }
    ts.forEachChild(node, find);
  };
  find(sourceFile);
  if (sites.size === 0) return [];

  const isRead =
    ts.isExternalModule(sourceFile) &&
    /\.[cm]?tsx?$/.test(sourceFile.fileName) &&
    !operatorsMayDispatch(ctx);
  const variables = isRead ? FileVariables.of(typeChecker, sourceFile) : undefined;
  if (variables) new CallSiteWalk(ctx, variables, sites).run();
  return [...sites.values()];
}

const notReached = (condition: RequiredCondition): Verdict => ({
  condition,
  outcome: "unknown",
  isReached: false,
  because: [],
  trusts: [],
});

/** Which labels are contract blocks in the function the walk is in. */
interface Labels {
  kind: ContractLabelKind;
}

class CallSiteWalk extends BodyFacts {
  /** The statements that nothing gets past. */
  private readonly ends = new Set<ts.Statement>();

  constructor(
    ctx: MacroContext,
    private readonly places: FileVariables,
    private readonly sites: Map<ts.CallExpression, CallSite>,
    private readonly labels: Labels = { kind: () => undefined }
  ) {
    super(ctx, ctx.sourceFile, places, new Terms(ctx, places, []), {
      labelKind: (label) => labels.kind(label),
      // A check that is not in the build says nothing.
      assertion: (block) =>
        shouldEmitCheck("precondition")
          ? extractConditionsFromBlock(block.statement).map(({ expression }) => ({
              condition: expression,
              trusts: [],
            }))
          : [],
      areEnsuresChecked: () => shouldEmitCheck("postcondition"),
    });
  }

  run(): void {
    this.statements(this.ctx.sourceFile.statements, new Map(), true);
  }

  // -------------------------------------------------------------------------
  // What can't be
  // -------------------------------------------------------------------------

  /** As in a contract function, but undefined where `condition` can't be `truth`. */
  protected override assume(
    state: State,
    condition: ts.Expression,
    truth: boolean,
    options: { trusts?: readonly TrustedFact[]; place?: Place } = {}
  ): State {
    if (!state) return undefined;
    const holds = (predicate: string): boolean => state.has(predicate);
    const said = this.terms.condition(condition, truth, { ...options.place, holds });
    const settled = said.flatMap((term) => (term?.variables.size === 0 ? [asFact(term)] : []));
    if (contradict(settled)) return undefined; // `if (false)`
    const terms = said.flatMap((term) => (term ? [term] : []));
    return this.unlessImpossible(super.assume(state, condition, truth, options), terms);
  }

  /** `news`: what was just added, when the rest is known to agree. */
  private unlessImpossible(state: State, news?: readonly Term[]): State {
    if (!state) return undefined;
    const isImpossible = news ? contradict(this.relevant(news, state)) : this.isImpossible(state);
    return isImpossible ? undefined : state;
  }

  private isImpossible(
    state: NonNullable<State>,
    also: ReadonlySet<ts.Symbol> = new Set()
  ): boolean {
    const facts = [...state.values()];
    const variables = new Set([...facts.flatMap((f) => [...f.variables]), ...also]);
    return contradict([...facts.map((f) => f.fact), ...this.constantsOf(variables)]);
  }

  // -------------------------------------------------------------------------
  // The walk
  // -------------------------------------------------------------------------

  protected override statements(
    statements: readonly ts.Statement[],
    before: State,
    isLast: boolean
  ): State {
    for (const s of statements) if (ts.isFunctionDeclaration(s)) this.enter(s, before);
    return super.statements(statements, before, isLast);
  }

  protected override statement(s: ts.Statement, state: State, isLast: boolean): State {
    if (!state) return undefined;
    if (mayBeRewritten(this.checker, s)) return this.without(state, this.effects.of(s));
    this.partsOf(s, state);
    const after = super.statement(s, state, isLast);
    return this.ends.has(s) ? undefined : after;
  }

  /** Read the expressions that are directly in `s`. */
  private partsOf(s: ts.Statement, state: State): void {
    if (ts.isIfStatement(s) || ts.isSwitchStatement(s) || ts.isForOfStatement(s)) {
      this.expression(s.expression, state);
    } else if (ts.isForInStatement(s) || ts.isExportAssignment(s)) {
      this.expression(s.expression, state);
    } else if (ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      this.expression(s.expression, this.without(state, this.effects.of(s)));
    } else if (ts.isForStatement(s)) {
      const again = this.without(state, this.effects.of(s));
      if (s.initializer) this.expression(s.initializer, state);
      if (s.condition) this.expression(s.condition, again);
      if (s.incrementor) this.expression(s.incrementor, again);
    } else if (
      ts.isExpressionStatement(s) ||
      ts.isVariableStatement(s) ||
      ts.isReturnStatement(s) ||
      ts.isThrowStatement(s) ||
      ts.isClassDeclaration(s)
    ) {
      this.expression(s, state);
      if (this.neverReturns(s)) this.ends.add(s);
    }
  }

  /** Does `s` call a function that TypeScript says never returns, whatever else it does? */
  private neverReturns(s: ts.Statement): boolean {
    const values = ts.isVariableStatement(s)
      ? s.declarationList.declarations.map((d) => d.initializer)
      : ts.isExpressionStatement(s)
        ? [s.expression]
        : [];
    return values.some((value) => {
      const e = value && unwrap(value);
      return e !== undefined && this.isCallThatNeverReturns(e);
    });
  }

  /**
   * By what the function says, or by a body that nothing leaves. The type of the call
   * is not enough: `last([])` is `never` where `last` returns a `T`, and it returns.
   * So does `const g = () => last([])`, whose type is inferred.
   */
  private isCallThatNeverReturns(e: ts.Expression): boolean {
    const call = ts.isAwaitExpression(e) ? unwrap(e.expression) : e;
    if (!ts.isCallExpression(call) || !this.isNever(e)) return false;
    const declaration = this.checker.getResolvedSignature(call)?.declaration;
    if (!declaration || ts.isJSDocSignature(declaration)) return false;
    // Declared as `reject<T = never>(…): Promise<T>`, and it never gives a `T`.
    const isOfLibrary = this.ctx.program.isSourceFileDefaultLibrary(declaration.getSourceFile());
    if (isOfLibrary && declaration.name?.getText() === "reject") return true;
    // Look at what follows again when the function may return: that changes what its file declares.
    // Where it states no type its body says it, and that is behind this file's types.
    if (!isOfLibrary) recordCrossFileRead(this.ctx.program, declaration.getSourceFile(), "seen");
    const signature = this.checker.getSignatureFromDeclaration(declaration);
    const isLeft = ts.NodeFlags.HasImplicitReturn | ts.NodeFlags.HasExplicitReturn;
    if (!signature || (!declaration.type && declaration.flags & isLeft)) return false;
    const returned = this.checker.getReturnTypeOfSignature(signature);
    const result = call === e ? returned : (this.checker.getAwaitedType(returned) ?? returned);
    return (result.flags & ts.TypeFlags.Never) !== 0;
  }

  private isNever(e: ts.Expression): boolean {
    return (this.checker.getTypeAtLocation(e).flags & ts.TypeFlags.Never) !== 0;
  }

  protected override blocksOf(
    s: ts.IterationStatement | ts.SwitchStatement | ts.TryStatement | ts.LabeledStatement,
    before: NonNullable<State>,
    base: State,
    isLast: boolean
  ): void {
    if (ts.isSwitchStatement(s)) return this.clausesOf(s, base);
    if (ts.isTryStatement(s)) {
      const [end, caught, last] = [s.tryBlock, s.catchClause?.block, s.finallyBlock].map(
        (block) => block && this.statement(block, base, false)
      );
      if ((s.finallyBlock && !last) || (!end && !caught)) this.ends.add(s);
      return;
    }
    if (ts.isLabeledStatement(s)) {
      if (!this.statement(s.statement, base, isLast) && !isLeftByBreak(s)) this.ends.add(s);
      return;
    }
    super.blocksOf(s, before, base, isLast);
    const isEndless =
      ts.isForStatement(s) && !s.condition
        ? true
        : ts.isForStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)
          ? !this.assume(base, ts.isForStatement(s) ? s.condition! : s.expression, false)
          : false;
    if (isEndless && !isLeftByBreak(s)) this.ends.add(s);
  }

  /** Each clause of a `switch`, with what its `case` says of the value. */
  private clausesOf(s: ts.SwitchStatement, base: State): void {
    if (!base) return;
    const { clauses } = s.caseBlock;
    const cases = clauses.flatMap((c) => (ts.isCaseClause(c) ? [c.expression] : []));
    // Every `case` before the one that matches has run.
    const all = cases.map((e) => this.effects.of(e));
    const changes: Changes = {
      variables: new Set(all.flatMap(({ variables }) => [...variables])),
      effect: all.some(({ effect }) => effect),
      mayReturn: false,
    };
    const start = this.without(base, changes);
    const place: Place = { holds: (predicate) => base.has(predicate) };
    const value = this.terms.read(s.expression, place);
    const given = (state: State, e: ts.Expression, op: "===" | "!=="): State => {
      const other = value && this.terms.read(e, place);
      const term = other && this.terms.equality(op, value, other);
      if (!state || !term) return state;
      if (term.variables.size === 0) return contradict([asFact(term)]) ? undefined : state;
      const next = new Map(state);
      this.add(next, this.factOf(term, `${s.expression.getText()} ${op} ${e.getText()}`, []));
      return this.unlessImpossible(this.without(next, changes), [term]);
    };
    for (const e of cases) this.expression(e, base);

    // One declared in a clause can be called from any of them.
    for (const { statements } of clauses) {
      for (const f of statements) if (ts.isFunctionDeclaration(f)) this.enter(f, base);
    }
    const none = cases.reduce<State>((state, e) => given(state, e, "!=="), start);
    let through: State;
    for (const clause of clauses) {
      const matched = ts.isCaseClause(clause) ? given(start, clause.expression, "===") : none;
      const disposes = clause.statements.some(declaresUsing);
      through = super.statements(clause.statements, this.join(through, matched), false);
      if (disposes) through = this.without(through, this.effects.of(clause));
    }
    const isSettled = clauses.some(ts.isDefaultClause) || !none;
    if (isSettled && !through && !isLeftByBreak(s)) this.ends.add(s);
  }

  // -------------------------------------------------------------------------
  // Functions and classes
  // -------------------------------------------------------------------------

  /** Walk a function that is made where `state` holds. */
  private enter(fn: ts.SignatureDeclaration, state: State): void {
    const { body } = fn as ts.FunctionLikeDeclaration;
    if (!state || !body || mayBeRewritten(this.checker, fn)) return;
    const { current } = this.places;
    const { kind } = this.labels;
    this.places.current = fn;
    const isContract = ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn);
    this.labels.kind = blockKindsIn(this.checker, fn as ts.FunctionLikeDeclaration, (label) =>
      this.ctx.labelBinding(label)
    );

    const inside = new Map(this.lasting(state));
    const own = this.entryFacts(fn, {
      isQuiet: true,
      nameOf: ({ name }) => {
        const symbol = this.checker.getSymbolAtLocation(name);
        return symbol ? this.terms.nameOf(symbol) : name.getText();
      },
    });
    for (const fact of own.values()) this.add(inside, fact);
    let entered = this.unlessImpossible(inside);
    for (const parameter of fn.parameters) this.expression(parameter, entered);
    if (ts.isBlock(body)) {
      if (isContract && shouldEmitCheck("precondition")) {
        for (const { expression } of parseContractBlocks(body, undefined, this.labels.kind)
          .requires) {
          entered = this.assume(entered, expression, true, { place: { outside: body } });
        }
      }
      this.statements(body.statements, entered, true);
    } else {
      this.expression(body, entered);
    }
    this.places.current = current;
    this.labels.kind = kind;
  }

  /** What `state` says that is true whenever a function made there runs. */
  private lasting(state: NonNullable<State>): NonNullable<State> {
    return new Map(
      [...state].filter(
        ([, fact]) =>
          !fact.untilEffect && [...fact.variables].every((v) => this.places.lasting(v) === "fixed")
      )
    );
  }

  /** Walk the members of a class. Its field initialisers and static blocks are functions too. */
  private classMembers(node: ts.ClassLikeDeclaration, state: NonNullable<State>): void {
    for (const clause of node.heritageClauses ?? []) {
      for (const { expression } of clause.types) this.expression(expression, state);
    }
    if (mayBeRewritten(this.checker, node)) return;
    const { current } = this.places;
    for (const member of node.members) {
      if (ts.isFunctionLike(member)) {
        this.enter(member, state);
        continue;
      }
      this.places.current = node;
      if (ts.isClassStaticBlockDeclaration(member)) {
        this.statements(member.body.statements, this.lasting(state), true);
      } else if (ts.isPropertyDeclaration(member) && member.initializer) {
        this.expression(member.initializer, this.lasting(state));
      }
      this.places.current = current;
    }
  }

  // -------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------

  /** Read `node`, which starts to run where `state` holds. */
  private expression(node: ts.Node, state: State): void {
    const changes = this.effects.of(node);
    this.visit(node, this.without(state, changes), changes);
  }

  /** Read a part of an expression that makes `changes`. `state` holds until all of it has run. */
  private visit(node: ts.Node, state: State, changes: Changes): void {
    if (!state || ts.isTypeNode(node)) return;
    if (ts.isFunctionLike(node)) return this.enter(node, state);
    if (ts.isClassLike(node)) return this.classMembers(node, state);
    if (this.effects.isUnknownMacro(node)) return;
    if (ts.isCallExpression(node) && this.effects.runsAtBuild(node)) return;
    const given = (condition: ts.Expression, truth: boolean): State =>
      this.without(this.assume(state, condition, truth), changes);
    if (ts.isBinaryExpression(node)) {
      const { kind } = node.operatorToken;
      const isAnd = kind === ts.SyntaxKind.AmpersandAmpersandToken;
      if (isAnd || kind === ts.SyntaxKind.BarBarToken) {
        this.visit(node.left, state, changes);
        this.visit(node.right, given(node.left, isAnd), changes);
        return;
      }
    }
    if (ts.isConditionalExpression(node)) {
      this.visit(node.condition, state, changes);
      this.visit(node.whenTrue, given(node.condition, true), changes);
      this.visit(node.whenFalse, given(node.condition, false), changes);
      return;
    }
    ts.forEachChild(node, (child) => this.visit(child, state, changes));
    const site = ts.isCallExpression(node) ? this.sites.get(node) : undefined;
    if (site) this.sites.set(site.call, { ...site, verdicts: this.judge(site, state) });
  }

  // -------------------------------------------------------------------------
  // The question
  // -------------------------------------------------------------------------

  /** A `comptime` value too: it is a literal once the file is built. */
  protected override stable(argument: ts.Expression): Term | undefined {
    const node = unwrap(argument);
    return ts.isCallExpression(node) && this.effects.runsAtBuild(node)
      ? this.terms.builtValue(node)
      : super.stable(argument);
  }

  private judge({ call, requires, verdicts }: CallSite, state: NonNullable<State>): Verdict[] {
    // By its types this can't run; or the user wants typesugar to leave it alone.
    if (
      call.arguments.some((a) => this.isNever(a)) ||
      isInOptedOutScope(this.ctx.sourceFile, call)
    ) {
      return [...verdicts];
    }
    const names = this.argumentsOf(call, requires.parameters);
    const variables = new Set([...names.values()].flatMap((term) => [...(term?.variables ?? [])]));
    if (this.isImpossible(state, variables)) return [...verdicts];
    return requires.conditions.map((condition) => {
      const reached = { ...notReached(condition), isReached: true };
      const terms = condition.expression
        ? this.terms.condition(condition.expression, true, { names })
        : [];
      // `o!.n > 0 && lo <= hi` may throw something else before it gets to `lo`.
      const parts = condition.expression ? partsOf(condition.expression) : [];
      const throwing = terms.findIndex((term, i) =>
        term ? this.terms.mayThrow(term.expr, { ofCallee: true }) : mayThrowAsWritten(parts[i])
      );
      const decided = throwing < 0 ? terms : terms.slice(0, throwing);
      const known = decided.flatMap((term) => (term ? [term] : []));
      if (known.length === 0) return reached;
      const facts = this.relevant(known, state);
      const isBroken = (given: readonly TypeFact[]): boolean =>
        contradict([...given, ...known.map(asFact)]);
      if (isBroken(facts)) {
        const needed = neededFor(facts, isBroken);
        return {
          ...reached,
          outcome: "violated",
          because: this.because(call, requires, condition, names, needed),
          trusts: needed.flatMap(trustOf),
        };
      }
      const isProven =
        known.length === terms.length &&
        known.every(
          (term) => this.prove([term], state) !== undefined || contradict([...facts, notTrue(term)])
        );
      return isProven ? { ...reached, outcome: "proven" } : reached;
    });
  }

  /** `lo is MAX (100)` for each argument that `condition` is about, then the facts used. */
  private because(
    { arguments: given }: ts.CallExpression,
    { parameters }: CalleeRequires,
    { expression }: RequiredCondition,
    names: ReadonlyMap<string, Term | undefined>,
    needed: readonly TypeFact[]
  ): string[] {
    const mentioned = namesIn(expression!);
    const shown = new Set<TypeFact>();
    const said = parameters.flatMap((parameter, i) => {
      const term = parameter && names.get(parameter.name);
      if (!term || !mentioned.has(parameter.name)) return [];
      const [variable] = term.variables;
      if (!variable) return [`${parameter.name} is ${this.terms.show(term.expr)}`];
      const text = given[i].getText();
      const value = this.terms.constant(variable);
      const constant = needed.find(
        (f) => f.variable === this.terms.nameOf(variable) && isConstant(f, value)
      );
      if (constant) shown.add(constant);
      if (constant) return [`${parameter.name} is ${text} (${this.terms.show(value!)})`];
      return text === parameter.name ? [] : [`${parameter.name} is ${text}`];
    });
    const facts = needed.filter((f) => !shown.has(f));
    return [...new Set([...said, ...facts.map((f) => this.asWritten(f))])];
  }

  /** What `fact` says, with the names that the user wrote. */
  private asWritten(fact: TypeFact): string {
    const [trust] = trustOf(fact);
    // Of whichever element, there: "element > 0".
    const expr = trust?.source === "refined-element" ? parsePredicate(fact.predicate) : undefined;
    return expr ? this.terms.show(expr) : (trust?.predicate ?? fact.predicate);
  }
}

const isConstant = (fact: TypeFact, value: Term["expr"] | undefined): boolean =>
  value !== undefined && fact.predicate.endsWith(`===${exprKey(value)})`);

/** `term` as a fact, to be put to the test with others. */
const asFact = ({ expr, valueTypes }: Term): TypeFact => ({
  variable: "",
  predicate: exprKey(expr),
  valueTypes,
});

const notTrue = ({ expr, valueTypes }: Term): TypeFact => ({
  variable: "",
  predicate: exprKey({ kind: "unary", op: "!", arg: expr }),
  valueTypes,
});

function namesIn(node: ts.Node): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

/** Is there a `break` in `s` that goes to the statement after it? */
function isLeftByBreak(s: ts.Statement): boolean {
  const labels = new Set<string>();
  if (ts.isLabeledStatement(s)) labels.add(s.label.text);
  for (let of = s.parent; ts.isLabeledStatement(of); of = of.parent) labels.add(of.label.text);
  const visit = (node: ts.Node, isInner: boolean): boolean => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
    if (ts.isBreakStatement(node)) return node.label ? labels.has(node.label.text) : !isInner;
    const inner =
      isInner ||
      (node !== s && (ts.isIterationStatement(node, false) || ts.isSwitchStatement(node)));
    return ts.forEachChild(node, (child) => visit(child, inner) || undefined) ?? false;
  };
  return visit(s, ts.isLabeledStatement(s));
}
