/**
 * `?.` before a call that typesugar rewrites: `it?.label(x).trim()`.
 *
 * In JavaScript a `?.` cuts the whole chain short: with no `it`, the arguments
 * aren't evaluated, `.trim()` isn't run, and the chain is `undefined`. A call
 * `label(it, x)` has no `?.`, so the chain is written with the test in front:
 *
 *     it == null ? undefined : label(it, x).trim()
 *
 * The value tested is evaluated once: a name is read again, anything else goes
 * into a variable first, `(_it = find(k)) == null ? undefined : label(_it, x)`.
 * No function is put around the call, so `await` and `yield` stay legal in the
 * arguments. The variable is declared in the nearest list of statements. An arrow
 * that is an expression gets one, and a class field or the default of a parameter,
 * where neither is legal, is put in a function that is called on the spot: a call
 * that runs the chain again, inside itself, has a variable of its own.
 *
 * The checked text (core's erased-expression.ts) stays one optional chain, for
 * TypeScript to give the result its `undefined` and to narrow `it` as it does for
 * a method. The function is handed along in it, and is called as a member of what
 * comes out:
 *
 *     it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x).trim()
 *
 * For an `it` that is never missing, by its type, the text has `label(it, x).trim()`.
 *
 * Which `?.` is written so is known only once a call after it is rewritten, and
 * that is decided on the way down, from the chain's last link to its first. So a
 * rewrite says so ({@link TransformedChains.keep}) before it visits what the call
 * is on. All of this is live state of one file's pass, by node.
 */

import * as ts from "typescript";
import {
  type ChainLink,
  type MacroContextImpl,
  TS9233,
  assignmentTargets,
  cloneWithoutComments,
  eraseTo,
  isLink,
  isOptionalLink,
  isSyntheticNode,
  linkedType,
  nullishOf,
  preserveSourceMap,
  questionOf,
  recordJavaScriptOnly,
  skipErasures,
  skipNonNull,
  withoutCasts,
} from "@typesugar/core";

/** The type of an expression as written, or undefined where there is none to tell. */
export type TypeOf = (e: ts.Expression) => ts.Type | undefined;

type Visit = (node: ts.Node) => ts.Node | ts.Node[];

/** A chain whose links are being visited. */
interface Chain {
  /** Its links, `!` aside. Without those of a value that was tested: that is a chain of its own. */
  readonly links: ReadonlySet<ts.Node>;
  /** The last of its calls that becomes a call of a function. */
  rewritten?: ts.CallExpression;
  /** The link with the `?.` that is written as a test, and the types to write it by. */
  cut?: { readonly at: ChainLink; readonly typeOf: TypeOf; tested?: Tested };
}

/** The value before a `?.`, `it` in `it?.label()`, once it is visited. */
interface Tested {
  /** Is it missing? Undefined when nothing that it can be counts as missing. */
  readonly isMissing?: ts.Expression;
  /** The value, for what comes after the test. A new node for each use. */
  read(): ts.Expression;
  /** Of `o.m?.()`: the object that `m` is called on. */
  readonly on?: () => ts.Expression;
  /** Of a call that becomes a call of a function: what cuts the chain short in the checked text. */
  readonly start?: CheckedStart;
}

/** How a chain starts in the checked text. */
interface CheckedStart {
  /** Makes `it?.constructor`, a function for any `it`: TypeScript narrows `it` by it. */
  narrowing?: () => ts.Expression;
  /** Can the value be missing in a way that TypeScript has nothing to narrow for: `find(k)?.label()`? */
  isUnsure: boolean;
  /** The types that the code is written by. */
  readonly typeOf: TypeOf;
}

/** A part of the value before a `?.` that the start of the chain can have need of: see `keepParts`. */
interface Part {
  /** What it became. */
  visited?: ts.Expression;
  /** Of an assignment or a comma, the start that writes it, if one does: that of the outermost chain. */
  by?: CheckedStart;
}

/** What TypeScript narrows as it does by a test of some value, and the types that it can have. */
interface Condition {
  readonly text: () => ts.Expression;
  readonly types: readonly ts.Type[];
  /** The assignments and commas in it: for the start to write instead of the call, if it is by this. */
  readonly parts: readonly ts.BinaryExpression[];
}

/** Functions that every value has. A type can have a member of its own with one of the names. */
const FUNCTIONS_OF_ALL = ["constructor", "isPrototypeOf", "propertyIsEnumerable"];

const NO_LINKS: ReadonlySet<ts.Node> = new Set();

const all = new WeakMap<MacroContextImpl, TransformedChains>();

/** The chains of the file that `ctx` transforms. */
export function chainsOf(ctx: MacroContextImpl): TransformedChains {
  let chains = all.get(ctx);
  if (!chains) all.set(ctx, (chains = new TransformedChains(ctx)));
  return chains;
}

export class TransformedChains {
  /** The chains around the node being visited, the innermost last. */
  private readonly open: Chain[] = [];
  /** What was written, by the chain's last link as the source has it. */
  private readonly written = new WeakMap<
    ts.Node,
    { readonly isMissing: ts.Expression; readonly rest: ts.Expression }
  >();
  /** Of `o.m?.()`: the access `o.m`, whose object has to be kept for the call. */
  private callee: { readonly at: ts.Node; on?: () => ts.Expression } | undefined;
  /** The names to declare in each list of statements being visited, the innermost last. */
  private readonly lists: ts.Identifier[][] = [];
  /** The calls of a method that become calls of a function. */
  private readonly supplied = new WeakSet<ts.Node>();
  /** The expressions of {@link runOnItsOwn}, each with what it is in. */
  private readonly bodies = new WeakMap<ts.Node, ts.Node>();
  /** What a chain starts with, if it is no reference. */
  private readonly parts = new WeakMap<ts.Node, Part>();

  constructor(private readonly ctx: MacroContextImpl) {}

  // -------------------------------------------------------------------------
  // On the way down
  // -------------------------------------------------------------------------

  /** Is `node` for {@link visit}? */
  concern(node: ts.Node): boolean {
    const body = runOnItsOwn(node);
    if (body) this.bodies.set(body, node);
    return (
      this.bodies.has(node) ||
      this.open[this.open.length - 1]?.cut?.at.expression === node ||
      this.opensChain(node)
    );
  }

  /** Is `node` the last link of a chain that isn't being visited yet? */
  private opensChain(node: ts.Node): node is ChainLink {
    return (
      isOptionalLink(node) &&
      !isSyntheticNode(node) &&
      !this.open[this.open.length - 1]?.links.has(node)
    );
  }

  /**
   * What becomes of the last link of a chain, of the value that a `?.` tests, or
   * of an expression that is run each time. `visit` is for what is in it.
   */
  visit(node: ts.Node, visit: Visit): ts.Node | ts.Node[] {
    const owner = this.bodies.get(node);
    if (owner) {
      this.bodies.delete(node);
      return this.visitBody(node, owner, visit);
    }
    const chain = this.open[this.open.length - 1];
    if (chain?.cut?.at.expression === node) {
      return (chain.cut.tested ??= this.testedValue(chain, chain.cut, visit)).read();
    }
    return this.opensChain(node) ? this.visitChain(node, visit) : visit(node);
  }

  /**
   * `(u) => { var _it; return …; }`, and `x = (() => { var _it; return …; })()`: a
   * variable further out would keep the last value that it was run for.
   */
  private visitBody(body: ts.Node, owner: ts.Node, visit: Visit): ts.Node | ts.Node[] {
    const names: ts.Identifier[] = [];
    const value = this.withList(names, () => this.visit(body, visit));
    if (names.length === 0 || Array.isArray(value)) return value;
    const f = this.ctx.factory;
    // A comment before it can end in a line break, which would end the `return`.
    const returned = eraseTo(f, value as ts.Expression, (e) => f.createParenthesizedExpression(e));
    const block = f.createBlock([this.declarationOf(names), f.createReturnStatement(returned)]);
    if (ts.isArrowFunction(owner)) return block;
    const run = f.createArrowFunction(undefined, undefined, [], undefined, undefined, block);
    const js = f.createCallExpression(f.createParenthesizedExpression(run), undefined, []);
    return eraseTo(f, js, () => value as ts.Expression);
  }

  private visitChain(last: ChainLink, visit: Visit): ts.Node | ts.Node[] {
    const links = new Set<ts.Node>();
    for (
      let link: ts.Expression = last;
      isOptionalLink(link);
      link = skipNonNull(link.expression)
    ) {
      links.add(link);
    }
    const chain: Chain = { links };
    // `a?.b.m?.()`: the object `a?.b` can't be kept without ending the chain in it.
    const calleeQuestion = this.callee?.at === last && !last.questionDotToken && questionOf(last);
    if (calleeQuestion) chain.cut = { at: calleeQuestion, typeOf: this.checkedType };
    const visited = this.within(chain, () => visit(last));
    const { cut } = chain;
    if (cut && !cut.tested) this.reportLost(cut.at);
    if (!cut?.tested?.isMissing || Array.isArray(visited)) return visited;
    return this.write(last, cut.tested.isMissing, visited as ts.Expression);
  }

  private within<T>(chain: Chain, run: () => T): T {
    this.open.push(chain);
    try {
      return run();
    } finally {
      this.open.pop();
    }
  }

  /**
   * `call`, a method call in an optional chain, is about to become a call of a
   * function: the `?.` before it has to be written as a test. To be told before
   * the receiver is visited. A `?.` of the call itself (`it.label?.()`) says that
   * the method may not be there, and a method that typesugar supplies always is.
   */
  keep(call: ts.CallExpression, typeOf: TypeOf): void {
    if (!isOptionalLink(call)) return;
    this.supplied.add(call);
    const chain = this.open[this.open.length - 1];
    if (chain?.links.has(call)) chain.rewritten ??= call;
    const at = questionOf(call.expression);
    if (at) this.cutAt(at, typeOf);
  }

  /** The `?.` of `at` has to be written as a test. To be told before what is tested is visited. */
  cutAt(at: ChainLink, typeOf: TypeOf = this.checkedType): void {
    const chain = this.open[this.open.length - 1];
    if (!chain?.links.has(at)) return this.reportLost(at);
    // One further back than a call that was rewritten itself, `it?.a.label?.().b()`, replaces it.
    chain.cut = { at, typeOf };
  }

  private reportLost(at: ChainLink): void {
    const why = "typesugar lost track of the chain (this is a bug in typesugar)";
    this.ctx.diagnostic(TS9233).at(at).withArgs({ why }).emit();
  }

  /** Is the `?.` of `link` written as a test? */
  isCut(link: ts.Node | undefined): boolean {
    return link !== undefined && this.open[this.open.length - 1]?.cut?.at === link;
  }

  private readonly checkedType: TypeOf = (e) => {
    if (isSyntheticNode(e)) return undefined;
    const type = this.ctx.typeChecker.getTypeAtLocation(e);
    return this.ctx.isTypeReliable(type) ? type : undefined;
  };

  // -------------------------------------------------------------------------
  // The value that is tested
  // -------------------------------------------------------------------------

  private testedValue(
    { rewritten }: Chain,
    { at, typeOf }: { readonly at: ChainLink; readonly typeOf: TypeOf },
    visit: Visit
  ): Tested {
    const f = this.ctx.factory;
    const source = at.expression;
    if (rewritten) this.keepParts(source);
    const outerCallee = this.callee;
    const callee: typeof this.callee = ts.isCallExpression(at)
      ? { at: withoutCasts(source) }
      : undefined;
    this.callee = callee;
    let value: ts.Expression;
    try {
      // A chain of its own, if it is one: not a link of the one it is tested in.
      value = this.within({ links: NO_LINKS }, () => this.visit(source, visit)) as ts.Expression;
    } finally {
      this.callee = outerCallee;
    }
    const start = rewritten && this.checkedStart(rewritten, source, typeOf);
    const kept = (): ts.Expression => (start ? f.createNonNullChain(value) : value);
    const on = callee?.on;
    const nullish = this.nullishTested(at, typeOf);
    // Each value it can have is one of the type's own: `?.` never finds it missing.
    if (nullish === "never") return { read: () => eraseTo(f, value, kept), start, on };

    const bare = skipErasures(value);
    const isName = ts.isIdentifier(bare) || isThis(bare);
    const name = isName ? undefined : this.variable("_it");
    const again = (): ts.Expression => (name ? f.createIdentifier(name) : cloneOf(bare));
    const tested = name ? f.createAssignment(f.createIdentifier(name), value) : bare;
    const isMissing = f.createBinaryExpression(
      name ? f.createParenthesizedExpression(tested) : tested,
      nullish === "either"
        ? ts.SyntaxKind.EqualsEqualsToken
        : ts.SyntaxKind.EqualsEqualsEqualsToken,
      nullish === "undefined" ? f.createIdentifier("undefined") : f.createNull()
    );
    const read = (): ts.Expression => preserveSourceMap(eraseTo(f, again(), kept), source);
    return { isMissing, read, on, start };
  }

  /**
   * What the test compares with. A type whose values are erased to `null` (`None`)
   * is there when it is `null`: only `undefined` is a missing one. Where it can be
   * missing as the same value, nothing at run time can tell the two apart.
   */
  private nullishTested(at: ChainLink, typeOf: TypeOf): "either" | "null" | "undefined" | "never" {
    const type = typeOf(at.expression);
    if (!type) return "either";
    const { declared, erased } = nullishOf(this.ctx.program, type);
    if (!erased.null && !erased.undefined) return "either";
    const missing = {
      null: declared.null,
      undefined: declared.undefined || this.mayBeCutShort(at.expression, typeOf),
    };
    const both = (["null", "undefined"] as const).find((value) => missing[value] && erased[value]);
    if (both) this.reportSameValue(at, type, both);
    if (erased.null && erased.undefined) return "never";
    return erased.null ? "undefined" : "null";
  }

  /** At run time, a missing value before the `?.` of `at` is the same as one that is there. */
  reportSameValue(at: ts.Node, type: ts.Type, both: "null" | "undefined"): void {
    const other = both === "null" ? "undefined" : "null";
    const { erased } = nullishOf(this.ctx.program, type);
    const text = this.ctx.typeChecker.typeToString(type);
    this.ctx
      .diagnostic(TS9233)
      .at(at)
      .withArgs({
        why:
          `'${text}' is '${both}' both when the value is missing and for a value it has ` +
          `(its representation can be '${both}')`,
      })
      .help(
        erased[other]
          ? `its representation can be '${other}' too: use the type's own empty value alone`
          : `use '${other}' for a missing one, or the type's own empty value alone`
      )
      .emit();
  }

  /** The nearest link in `e` whose `?.` can find nothing: that of a supplied method's `()` can't. */
  private questionIn(e: ts.Expression): ChainLink | undefined {
    const link = questionOf(e);
    return link && this.supplied.has(link) ? this.questionIn(link.expression) : link;
  }

  /** Can the value of `e` be `null` or `undefined`, for all that is known? */
  private mayBeMissing(e: ts.Expression, typeOf: TypeOf): boolean {
    const type = typeOf(e);
    return !type || this.isNullable(type) || this.mayBeCutShort(e, typeOf);
  }

  /**
   * Can `e` be `undefined` because of a chain in it that was cut short, where its type
   * doesn't say so? One that typesugar recovered doesn't: there is no asking for that type.
   */
  private mayBeCutShort(e: ts.Expression, typeOf: TypeOf): boolean {
    if (this.checkedType(e) || ts.isNonNullExpression(e)) return false;
    if (ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) || ts.isAwaitExpression(e)) {
      return this.mayBeMissing(e.expression, typeOf);
    }
    if (ts.isIdentifier(e)) {
      const declared = this.ctx.typeChecker.getSymbolAtLocation(e)?.valueDeclaration;
      const from = declared && ts.isVariableDeclaration(declared) && declared.initializer;
      return !!from && this.mayBeMissing(from, typeOf);
    }
    const question = this.questionIn(e);
    return question !== undefined && this.mayBeMissing(question.expression, typeOf);
  }

  private isNullable(type: ts.Type): boolean {
    return this.ctx.typeChecker.getNonNullableType(type) !== type;
  }

  // -------------------------------------------------------------------------
  // On the way up
  // -------------------------------------------------------------------------

  /**
   * `visited` is `node` with its children visited, and has the chain's flag if
   * `node` has it. A link that no `?.` is left before is no part of a chain any
   * more: TypeScript's own emit fails on one that says it is. The checked text has
   * every link as written.
   */
  finish(node: ts.Node, visited: ts.Node): ts.Node {
    if (ts.isDeleteExpression(visited)) {
      return this.finishDelete(node as ts.DeleteExpression, visited);
    }
    const part = this.parts.get(node);
    if (part) part.visited = visited as ts.Expression;
    if (part && ts.isBinaryExpression(visited)) return this.finishPart(node, part, visited);
    if (ts.isCallExpression(node)) this.checkParentheses(node, node.expression);
    if (ts.isTaggedTemplateExpression(node)) this.checkParentheses(node, node.tag);
    if (!isLink(visited) && !ts.isNonNullExpression(visited)) return visited;
    let js: ts.Expression = visited;
    if (isChained(visited)) {
      const cut = this.isCut(node) ? this.open[this.open.length - 1]?.cut : undefined;
      const on = cut?.tested?.on;
      const question = isLink(visited) ? visited.questionDotToken : undefined;
      if (on && ts.isCallExpression(visited)) js = this.callOn(visited, on);
      else if (cut || (!question && !isChained(visited.expression))) js = this.plain(visited);
    }
    if (this.callee?.at === node && isAccess(js)) js = this.keepObject(js, this.callee);
    if (js === visited) return visited;
    return preserveSourceMap(
      eraseTo(this.ctx.factory, js, () => visited),
      node
    );
  }

  /** `link` as one that is in no optional chain. */
  private plain(link: ChainLink | ts.NonNullExpression): ts.Expression {
    const f = this.ctx.factory;
    const made = ts.isPropertyAccessExpression(link)
      ? f.createPropertyAccessExpression(link.expression, link.name)
      : ts.isElementAccessExpression(link)
        ? f.createElementAccessExpression(link.expression, link.argumentExpression)
        : ts.isCallExpression(link)
          ? f.createCallExpression(link.expression, link.typeArguments, link.arguments)
          : f.createNonNullExpression(link.expression);
    ts.setTextRange(ts.setOriginalNode(made, link), link);
    // What is before the chain is printed with the value that is tested.
    return ts.setCommentRange(made, { pos: -1, end: link.end });
  }

  /** `o.m?.(x)` after its test: `_m.call(o, x)`, for `m` to have its `this`. */
  private callOn(call: ts.CallExpression, on: () => ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    const callee = f.createPropertyAccessExpression(call.expression, "call");
    return f.createCallExpression(callee, undefined, [on(), ...call.arguments]);
  }

  /** `(_o = o()).m`, and in `callee` how to read that object again. */
  private keepObject(
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    callee: { on?: () => ts.Expression }
  ): ts.Expression {
    const f = this.ctx.factory;
    const object = access.expression;
    const bare = skipErasures(object);
    if (bare.kind === ts.SyntaxKind.SuperKeyword) {
      callee.on = () => f.createThis();
      return access;
    }
    if (ts.isIdentifier(bare) || isThis(bare)) {
      callee.on = () => cloneOf(bare);
      return access;
    }
    const name = this.variable("_on");
    callee.on = () => f.createIdentifier(name);
    const kept = f.createParenthesizedExpression(
      f.createAssignment(f.createIdentifier(name), object)
    );
    return ts.isPropertyAccessExpression(access)
      ? f.updatePropertyAccessExpression(access, kept, access.name)
      : f.updateElementAccessExpression(access, kept, access.argumentExpression);
  }

  /** The chain that ends in `last`, whose links after the test are `rest`. */
  private write(last: ChainLink, isMissing: ts.Expression, rest: ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    this.written.set(last, { isMissing, rest });
    const missing = f.createIdentifier("undefined");
    const js = f.createConditionalExpression(isMissing, undefined, missing, undefined, rest);
    const inChain = (value: ts.Expression): ts.Expression =>
      ts.isConditionalExpression(value) ? value.whenFalse : value;
    return preserveSourceMap(eraseTo(f, js, inChain), last);
  }

  /** `delete it?.label().k`: `true` when there is no `it`, as in JavaScript. */
  private finishDelete(node: ts.DeleteExpression, visited: ts.DeleteExpression): ts.Expression {
    const chain = this.written.get(withoutCasts(node.expression));
    if (!chain) return visited;
    const f = this.ctx.factory;
    const deleted = f.createDeleteExpression(chain.rest);
    const js = f.createConditionalExpression(
      chain.isMissing,
      undefined,
      f.createTrue(),
      undefined,
      deleted
    );
    return preserveSourceMap(
      eraseTo(f, js, () => visited),
      node
    );
  }

  /**
   * `(it?.label().run)()`: the parentheses end the chain, and the call still has
   * the object of `run` as its `this`. A test in front has nowhere to keep that.
   */
  private checkParentheses(node: ts.Node, callee: ts.Expression): void {
    const inner = withoutCasts(callee);
    if (inner === callee || !isAccess(inner) || !this.written.has(inner)) return;
    this.ctx
      .diagnostic(TS9233)
      .at(node)
      .withArgs({ why: "the function in parentheses is called with no 'this' of its own" })
      .help("take the parentheses away, or test the value first")
      .emit();
  }

  // -------------------------------------------------------------------------
  // The checked text of a call that becomes a call of a function
  // -------------------------------------------------------------------------

  /**
   * How a chain starts in the checked text, for a `?.` that tests `source`. Undefined where
   * nothing can be missing. TypeScript has the plain call then, as it has to: a call by the
   * function's own name is the only one that asserts, or that nothing after it is reached.
   *
   * What TypeScript narrows by (a name, a property, a condition in parentheses) starts the chain,
   * and the value is read again for the function. Any other is written once, for the function: one
   * that is a chain too would double the text for each `?.`. To be asked once `source` is visited,
   * when the calls in it that typesugar supplies are known.
   */
  private checkedStart(
    rewritten: ts.CallExpression,
    source: ts.Expression,
    typeOf: TypeOf
  ): CheckedStart | undefined {
    const mayBeMissing = this.mayBeMissing(source, typeOf);
    const start: CheckedStart = { isUnsure: mayBeMissing, typeOf };
    const by = this.narrowingIn(rewritten.expression, start, mayBeMissing);
    if (!by) return mayBeMissing ? start : undefined;
    start.narrowing = by.text;
    for (const part of by.parts) this.parts.get(part)!.by = start;
    // Not by `a` in `a?.find()?.label()`, which can be there with nothing found.
    if (by.reference && by.reference.end >= source.end) start.isUnsure = false;
    return start;
  }

  /**
   * What TypeScript narrows by the `?.`s of the chain that ends in `last`, as a chain that is a
   * function: `it?.constructor`. By the longest reference in it, which narrows the others, or
   * else by what is in parentheses, where the chain ends: `(a && b)?.constructor`.
   */
  private narrowingIn(
    last: ts.Expression,
    start: CheckedStart,
    mayBeMissing = true
  ): (Condition & { readonly reference?: ts.Expression }) | undefined {
    for (let link: ts.Expression = last; ts.isOptionalChain(link); link = link.expression) {
      const e = link.expression;
      // A method that typesugar supplies isn't there to read.
      if (!isLink(link) || this.supplied.has(link)) continue;
      // `it!?.label()` narrows `it`, and is never missing.
      const canStart = mayBeMissing || ts.isNonNullExpression(e);
      const reference = canStart ? referenceIn(e) : undefined;
      const type = reference && start.typeOf(e);
      if (type && !this.isNullable(linkedType(this.ctx.typeChecker, link, type))) {
        const on = this.referenceTo(e, start, type);
        const by = on && this.memberOf(on, link);
        if (by) return { ...by, reference: e };
      }
      if (ts.isOptionalChain(e) || !mayBeMissing) continue;
      const on = this.conditionOf(e, start);
      return on && this.memberOf(on, link);
    }
    return undefined;
  }

  /** `it?.constructor`, with the `?.` of `link`. */
  private memberOf(on: Condition, link: ChainLink): Condition | undefined {
    const { factory: f } = this.ctx;
    const member = this.functionOf(on.types);
    if (!member) return undefined;
    const text = (): ts.Expression => {
      const question = link.questionDotToken && f.createToken(ts.SyntaxKind.QuestionDotToken);
      return f.createPropertyAccessChain(on.text(), question, member);
    };
    return { text, types: [], parts: on.parts };
  }

  /**
   * What `if (e)` narrows by, where `e` is before a `?.`: TypeScript goes on from there only if
   * `e` is true. Undefined for a value by which it narrows nothing, such as a call.
   */
  private conditionOf(e: ts.Expression, start: CheckedStart): Condition | undefined {
    const f = this.ctx.factory;
    if (ts.isParenthesizedExpression(e)) {
      const inner = this.conditionOf(e.expression, start);
      return (
        inner && {
          ...inner,
          text: () => preserveSourceMap(f.createParenthesizedExpression(inner.text()), e),
        }
      );
    }
    if (referenceIn(e)) {
      const type = start.typeOf(e);
      return type && this.referenceTo(e, start, type);
    }
    if (ts.isOptionalChain(e)) return this.narrowingIn(e, start);
    if (!ts.isBinaryExpression(e) || !isLogical(e)) return undefined;
    if (changesTypes(this.ctx.typeChecker, e)) return undefined;
    const left = this.conditionOf(e.left, start);
    const right = this.conditionOf(e.right, start);
    // Of `a || b`, either can be the one that is there.
    if (!isAnd(e) && !(left && right)) return undefined;
    const [a, b] = [left ?? this.whole(e.left, start), right ?? this.whole(e.right, start)];
    return (
      a &&
      b && {
        text: () => f.createBinaryExpression(a.text(), e.operatorToken.kind, b.text()),
        types: [...a.types, ...b.types],
        parts: [],
      }
    );
  }

  /** The part `e` of the value, written once more. */
  private whole(e: ts.Expression, start: CheckedStart): Condition | undefined {
    const visited = this.parts.get(e)?.visited;
    const type = start.typeOf(e);
    return visited && type && { text: () => visited, types: [type], parts: [] };
  }

  /**
   * The reference `e` where a chain starts. What is assigned in it is assigned there. Undefined if
   * the value of that can't be read again.
   */
  private referenceTo(e: ts.Expression, start: CheckedStart, type: ts.Type): Condition | undefined {
    const parts: ts.BinaryExpression[] = [];
    let first = firstIn(e);
    for (; first && isComma(first); first = firstIn(first.right)) parts.push(first);
    if (first && !this.readAgain(first)) return undefined;
    if (first) parts.push(first);
    return { text: () => this.known(e, start), types: [type], parts };
  }

  /**
   * To be told of before `e`, the value before a `?.`, is visited: the assignment, the comma or
   * the logical expression that it starts with, and the operands of that.
   */
  private keepParts(e: ts.Expression): void {
    const first = firstIn(e);
    if (!first || this.parts.has(first)) return;
    this.parts.set(first, {});
    if (isComma(first)) return this.keepParts(first.right);
    if (!isLogical(first)) return;
    for (const operand of [first.left, first.right]) {
      this.keepParts(operand);
      this.parts.set(operand, {});
    }
  }

  /** `u = q.shift()`: a read of `u` in the checked text, if the start of the chain has the assignment. */
  private finishPart(node: ts.Node, part: Part, visited: ts.BinaryExpression): ts.Expression {
    const kept = (): ts.Expression => (part.by ? this.known(node as ts.BinaryExpression) : visited);
    return preserveSourceMap(eraseTo(this.ctx.factory, visited, kept), node);
  }

  /**
   * How the value of the assignment `e` is written again: as the variable or property, if that is
   * declared with the value's types, or else as the assignment, `w = u!`, if it has the same type
   * the second time. Undefined if neither will do.
   */
  private readAgain(e: ts.BinaryExpression): "variable" | "assignment" | undefined {
    const { typeChecker: checker } = this.ctx;
    const symbol = checker.getSymbolAtLocation(e.left);
    if (symbol && (ts.isIdentifier(e.left) || !changesTypes(checker, e.right))) {
      // Of an accessor, what `get` returns.
      const declared = this.partsOf(checker.getTypeOfSymbol(symbol));
      // `w ??= u` can leave `w` as it was: narrowed to a part of a union.
      const isAll = e.operatorToken.kind === ts.SyntaxKind.EqualsToken || declared.length === 1;
      if (isAll && isSame(declared, this.partsOf(this.checkedType(e)))) return "variable";
    }
    return this.isSameAgain(e) ? "assignment" : undefined;
  }

  /**
   * Has the right side of the assignment `e` the same type when it is written twice? TypeScript can
   * have narrowed what it reads by then: not if it changes nothing, and reads nothing that `e` assigns.
   */
  private isSameAgain(e: ts.BinaryExpression): boolean {
    const { typeChecker: checker } = this.ctx;
    if (e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    const type = this.checkedType(e);
    // One error is enough for a wrong assignment.
    if (!type || !checker.isTypeAssignableTo(type, checker.getTypeAtLocation(e.left))) return false;
    const right = withoutCasts(e.right);
    const isSteady = isAssignment(right) ? this.isSameAgain(right) : !changesTypes(checker, right);
    const isApart = assignmentTargets(e).every((place) => timesRead(right, place) === 0);
    return isSteady && (isApart || this.isReadAsDeclared(e.left, right));
  }

  /**
   * Is all that `n` reads of `w`, a variable or property, of its declared type, as `w.parent` is in
   * `w = w.parent`? Then it is after an assignment to `w` too, if the type of `w` is no union.
   */
  private isReadAsDeclared(w: ts.Expression, n: ts.Node): boolean {
    const { typeChecker: checker } = this.ctx;
    const symbol = checker.getSymbolAtLocation(w);
    const declared = symbol ? this.partsOf(checker.getTypeOfSymbol(symbol)) : [];
    if (declared.length !== 1) return false;
    /** So are the members read of `e`: `e.parent` isn't after `if (e.parent)`. */
    const hasDeclared = (e: ts.Expression): boolean => {
      const { parent } = e;
      if (isSameValue(e)) return hasDeclared(parent as ts.Expression);
      if (!isAccess(parent) || parent.expression !== e) return true;
      const member = checker.getSymbolAtLocation(parent);
      const [type, all] = [
        checker.getTypeAtLocation(parent),
        member && checker.getTypeOfSymbol(member),
      ];
      const isWhole =
        !!all &&
        isSame(this.partsOf(type), this.partsOf(all)) &&
        this.isNullable(type) === this.isNullable(all);
      return isWhole && hasDeclared(parent);
    };
    const isUnchanged = (child: ts.Node): boolean => {
      if (!isSamePlace(child, w)) return !ts.forEachChild(child, (c) => !isUnchanged(c));
      const { parent } = child;
      // By then it is there. That is the same for `w!`, `w?.parent` and `w && w.parent`, but not for `f(w)`.
      const type = checker.getTypeAtLocation(child);
      const isTested =
        ts.isNonNullExpression(parent) ||
        (isLink(parent) && parent.expression === child) ||
        (parent === n && ts.isBinaryExpression(parent) && isAnd(parent));
      if (!isTested && this.isNullable(type)) return false;
      return isSame(this.partsOf(type), declared) && hasDeclared(child as ts.Expression);
    };
    return isUnchanged(n);
  }

  /** The types that a value of `type` can have if it is there. */
  private partsOf(type: ts.Type | undefined): readonly ts.Type[] {
    const there = type && this.ctx.typeChecker.getNonNullableType(type);
    return !there ? [] : there.isUnion() ? there.types : [there];
  }

  /** The name of a member that a value of any of `types` has if it is there, a function for any value. */
  private functionOf(types: readonly ts.Type[]): string | undefined {
    const { typeChecker: checker, program } = this.ctx;
    const isOfAll = (d: ts.Declaration): boolean =>
      program.isSourceFileDefaultLibrary(d.getSourceFile());
    return FUNCTIONS_OF_ALL.find((name) =>
      types.every((type) => {
        const there = checker.getApparentType(checker.getNonNullableType(type));
        if (there.flags & ts.TypeFlags.Never) return true;
        const { declarations = [] } = checker.getPropertyOfType(there, name) ?? {};
        return declarations.length > 0 && declarations.every(isOfAll);
      })
    );
  }

  /**
   * The reference `e` once more, for `start` if that writes what `e` begins with: `a!.b` for
   * `a.b`, with no error of its own for what is before it.
   */
  private known(e: ts.Expression, start?: CheckedStart): ts.Expression {
    const f = this.ctx.factory;
    if (ts.isParenthesizedExpression(e)) {
      const inner = f.createParenthesizedExpression(this.known(e.expression, start));
      return preserveSourceMap(inner, e);
    }
    if (ts.isNonNullExpression(e)) return f.createNonNullChain(this.known(e.expression, start));
    if (ts.isBinaryExpression(e)) {
      const { by, visited } = this.parts.get(e) ?? {};
      const made = visited as ts.BinaryExpression | undefined;
      const isStart = start !== undefined && (!by || by === start);
      if (isComma(e)) {
        // Kept: TypeScript doesn't narrow by the chain in `(b, it?.a)`.
        const left = (isStart && made?.left) || f.createVoidZero();
        return preserveSourceMap(f.createComma(left, this.known(e.right, start)), e);
      }
      if (isStart && made) return made;
      if (!made || !by || this.readAgain(e) === "variable") return this.known(e.left);
      return f.createAssignment(made.left, f.createNonNullExpression(made.right));
    }
    if (!isAccess(e)) return preserveSourceMap(cloneOf(e), e);
    const type = this.checkedType(e.expression);
    const isThere = type && !this.isNullable(linkedType(this.ctx.typeChecker, e, type));
    const before = this.known(e.expression, start);
    // Not before a `?.`: a `!` would end the chain, and TypeScript narrows nothing further back.
    const on = isThere || e.questionDotToken ? before : f.createNonNullChain(before);
    const question = e.questionDotToken && f.createToken(ts.SyntaxKind.QuestionDotToken);
    const made = ts.isPropertyAccessExpression(e)
      ? f.createPropertyAccessChain(on, question, cloneOf(e.name))
      : f.createElementAccessChain(on, question, cloneOf(e.argumentExpression));
    // The JavaScript has no such read, so none that typesugar failed to erase.
    return preserveSourceMap(
      eraseTo(f, made, () => made, { isRead: true }),
      e
    );
  }

  /**
   * `node`, a call that became `made`: a link of the chain in the checked text, as
   * the method is in the source.
   */
  finishCall(node: ts.Node, made: ts.Node | ts.Node[]): ts.Node | ts.Node[] {
    const { rewritten, cut } = this.open[this.open.length - 1] ?? {};
    const start = cut?.tested?.start;
    if (!start || rewritten !== node || Array.isArray(made)) return made;
    const inChain = (value: ts.Expression): ts.Expression =>
      preserveSourceMap(this.asLink(value, start, rewritten), rewritten);
    return preserveSourceMap(eraseTo(this.ctx.factory, made as ts.Expression, inChain), node);
  }

  /**
   * `it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x)`, and
   * `[{ label }].pop()?.label(find(k)!, x)` for a value that TypeScript doesn't narrow. The
   * members are ES5's.
   */
  private asLink(
    value: ts.Expression,
    { narrowing, isUnsure }: CheckedStart,
    method: ts.CallExpression
  ): ts.Expression {
    const f = this.ctx.factory;
    const { name } = method.expression as ts.PropertyAccessExpression;
    const question = f.createToken(ts.SyntaxKind.QuestionDotToken);
    // As links of a chain: anywhere else the factory puts parentheses around one.
    const call = (
      on: ts.Expression,
      name: string | ts.Identifier,
      ...args: ts.Expression[]
    ): ts.Expression =>
      f.createCallChain(
        f.createPropertyAccessChain(on, undefined, name),
        undefined,
        undefined,
        args
      );

    const root = ts.isCallExpression(value) ? rootOf(value.expression) : undefined;
    const held = f.createObjectLiteralExpression([
      root
        ? preserveSourceMap(f.createShorthandPropertyAssignment(cloneOf(root)), name)
        : f.createPropertyAssignment(cloneOf(name), this.identity()),
    ]);
    let from: ts.Expression = isUnsure ? f.createArrayLiteralExpression([held]) : held;
    if (narrowing) {
      const first = f.createArrowFunction(
        undefined,
        undefined,
        [f.createParameterDeclaration(undefined, undefined, "f")],
        undefined,
        undefined,
        f.createIdentifier("f")
      );
      const letters = call(call(narrowing(), "toString"), "split", f.createStringLiteral(""));
      from = call(letters, "reduce", first, from);
    }
    // An error for the chain so far is where the source's starts, and one for the function is
    // at the method's name.
    if (isUnsure) from = call(from, preserveSourceMap(f.createIdentifier("pop"), method));
    const memberOf = (on: ts.Expression, member: ts.MemberName): ts.Expression => {
      const mapped = preserveSourceMap(cloneOf(member), name);
      return f.createPropertyAccessChain(on, isUnsure ? question : undefined, mapped);
    };
    if (!root || !ts.isCallExpression(value)) {
      return f.createCallChain(memberOf(from, name), undefined, undefined, [value]);
    }
    const within = (callee: ts.Expression): ts.Expression =>
      ts.isPropertyAccessExpression(callee)
        ? f.createPropertyAccessChain(within(callee.expression), undefined, callee.name)
        : memberOf(from, root);
    const callee = within(value.expression);
    return f.createCallChain(callee, undefined, value.typeArguments, value.arguments);
  }

  /** `<V extends unknown>(v: V): V => v`, which a `.tsx` file can have too. */
  private identity(): ts.Expression {
    const f = this.ctx.factory;
    const V = f.createTypeReferenceNode("V");
    const unknown = f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
    return f.createArrowFunction(
      undefined,
      [f.createTypeParameterDeclaration(undefined, "V", unknown)],
      [f.createParameterDeclaration(undefined, undefined, "v", undefined, V)],
      V,
      undefined,
      f.createIdentifier("v")
    );
  }

  // -------------------------------------------------------------------------
  // Variables
  // -------------------------------------------------------------------------

  private variable(base: string): string {
    const names = this.lists[this.lists.length - 1];
    if (!names) throw new Error("an optional chain outside any list of statements");
    let name = this.ctx.tryShortName(base);
    for (let i = 2, tried = base; name.text !== tried && i < 1000; i++) {
      tried = `${base}${i}`;
      name = this.ctx.tryShortName(tried);
    }
    names.push(name);
    return name.text;
  }

  /** Visits the statements of `node` by `visit`, and declares in them the variables that they need. */
  withVariables<T extends ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause>(
    visit: () => T
  ): T {
    const names: ts.Identifier[] = [];
    const visited = this.withList(names, visit);
    return names.length > 0 ? this.declare(visited, names) : visited;
  }

  private withList<T>(names: ts.Identifier[], visit: () => T): T {
    this.lists.push(names);
    try {
      return visit();
    } finally {
      this.lists.pop();
    }
  }

  private declarationOf(names: readonly ts.Identifier[]): ts.Statement {
    const f = this.ctx.factory;
    // `var`: it may be set in a function that is called before this line is reached.
    const declared = f.createVariableStatement(
      undefined,
      names.map((name) => f.createVariableDeclaration(name))
    );
    recordJavaScriptOnly(declared);
    return declared;
  }

  private declare<T extends ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause>(
    list: T,
    names: readonly ts.Identifier[]
  ): T {
    const f = this.ctx.factory;
    const declared = this.declarationOf(names);
    const { statements } = list;
    let at = 0;
    while (at < statements.length && isDirective(statements[at])) at++;
    for (let i = at; i < statements.length && ts.isSourceFile(list); i++) {
      const isRemoved = statements[i].kind === ts.SyntaxKind.NotEmittedStatement;
      if (!ts.isImportDeclaration(statements[i]) && !isRemoved) break;
      at = i + 1;
    }
    const all = [...statements.slice(0, at), declared, ...statements.slice(at)];
    const node: ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseOrDefaultClause = list;
    return (
      ts.isSourceFile(node)
        ? f.updateSourceFile(node, all)
        : ts.isBlock(node)
          ? f.updateBlock(node, all)
          : ts.isModuleBlock(node)
            ? f.updateModuleBlock(node, all)
            : ts.isCaseClause(node)
              ? f.updateCaseClause(node, node.expression, all)
              : f.updateDefaultClause(node, all)
    ) as T;
  }
}

function cloneOf<T extends ts.Expression>(e: T): T {
  return cloneWithoutComments(e);
}

/**
 * The expression in `node` that is run again and again, with no list of statements around it:
 * the body of an arrow, the value of a class field, and what is worked out for a parameter.
 */
function runOnItsOwn(node: ts.Node): ts.Expression | undefined {
  if (ts.isArrowFunction(node)) return ts.isBlock(node.body) ? undefined : node.body;
  if (ts.isPropertyDeclaration(node) || ts.isParameter(node)) return node.initializer;
  if (isSyntheticNode(node)) return undefined;
  const isInParameter = (e: ts.Node): boolean =>
    ts.isBindingElement(e) && ts.isParameter(ts.walkUpBindingElementsAndPatterns(e));
  if (ts.isBindingElement(node)) return isInParameter(node) ? node.initializer : undefined;
  if (ts.isComputedPropertyName(node) && isInParameter(node.parent)) return node.expression;
  return undefined;
}

/** What `e` starts with, if that has an operator: `u = q.shift()` in `(u = q.shift())?.find()`. */
function firstIn(e: ts.Expression): ts.BinaryExpression | undefined {
  while (isLink(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    e = e.expression;
  }
  return ts.isBinaryExpression(e) && !isSyntheticNode(e) ? e : undefined;
}

function isComma(e: ts.BinaryExpression): boolean {
  return e.operatorToken.kind === ts.SyntaxKind.CommaToken;
}

/** `a = b`, `a ??= b`, `a += b`, … */
function isAssignment(n: ts.Node): n is ts.BinaryExpression {
  if (!ts.isBinaryExpression(n)) return false;
  const { kind } = n.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function isSame(a: readonly ts.Type[], b: readonly ts.Type[]): boolean {
  return a.length === b.length && a.every((type) => b.includes(type));
}

/**
 * Can TypeScript have another type for something in `n` once `n` is evaluated? What its binder says
 * changes one, apart from conditions: an assignment, `++` and `delete`, a call on either side of a
 * comma, which can assert, a function that is called on the spot, and `xs.push(x)` for an `xs`
 * without a type of its own. `n` is `all` or a part of it.
 */
function changesTypes(checker: ts.TypeChecker, n: ts.Node, all = n): boolean {
  if (isAssignment(n) || ts.isDeleteExpression(n)) return true;
  // `i++`: a `1 | 2` is a `number` by then, for another `i`.
  if (assignmentTargets(n).some((i) => timesRead(all, i) > 1)) return true;
  if (ts.isBinaryExpression(n) && isComma(n)) {
    if ([n.left, n.right].some((e) => mayAssert(checker, e))) return true;
  }
  if (ts.isCallExpression(n)) {
    if (ts.isFunctionLike(withoutCasts(n.expression)) || growsType(checker, n)) return true;
  }
  // What is in a function runs later, for the types that TypeScript has here.
  if (ts.isFunctionLike(n)) return false;
  return ts.forEachChild(n, (child) => changesTypes(checker, child, all)) ?? false;
}

/** Can `e`, on a side of a comma, be `asserts x is A`? One that typesugar supplies can. */
function mayAssert(checker: ts.TypeChecker, e: ts.Expression): boolean {
  if (!ts.isCallExpression(e)) return false;
  const signature = checker.getResolvedSignature(e);
  if (!signature?.declaration) return true;
  const kind = checker.getTypePredicateOfSignature(signature)?.kind;
  return (
    kind === ts.TypePredicateKind.AssertsIdentifier || kind === ts.TypePredicateKind.AssertsThis
  );
}

/** `xs.push(1)` and `xs.unshift(1)` after `const xs = []` or `let xs`. */
function growsType(checker: ts.TypeChecker, { expression: callee }: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (callee.name.text !== "push" && callee.name.text !== "unshift") return false;
  const decl = checker.getSymbolAtLocation(callee.expression)?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || decl.type) return false;
  const { initializer: first } = decl;
  return !first || (ts.isArrayLiteralExpression(first) && first.elements.length === 0);
}

/** How often `place`, or a part of it, is read in `n`. */
function timesRead(n: ts.Node, place: ts.Expression): number {
  if (isSamePlace(n, place)) return 1;
  let times = 0;
  ts.forEachChild(n, (child) => {
    times += timesRead(child, place);
  });
  return times;
}

/**
 * Are both the same variable, `this`, or the same member of one? As far as the text tells: it is taken
 * as the same for another variable of that name, a key that isn't written out, and two calls.
 */
function isSamePlace(a: ts.Node, b: ts.Node): boolean {
  const [x, y] = [a, b].map((n) => (ts.isExpression(n) ? withoutCasts(n) : n));
  if (isAccess(x) && isAccess(y)) {
    const [key, other] = [keyOf(x), keyOf(y)];
    const isSameKey = key === undefined || other === undefined || key === other;
    return isSameKey && isSamePlace(x.expression, y.expression);
  }
  if (!ts.isIdentifier(x)) return x.kind === y.kind;
  const isMember = ts.isPropertyAccessExpression(x.parent) && x.parent.name === x;
  return !isMember && ts.isIdentifier(y) && x.text === y.text;
}

/** `last` for `o.last` and `o["last"]`. Undefined for `o[k]`. */
function keyOf(e: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  const { argumentExpression: key } = e;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;
}

/** Does `e` stand for all that it is in: `(e)`, `e!`, `(b, e)`? */
function isSameValue(e: ts.Expression): boolean {
  const { parent } = e;
  return (
    ts.isParenthesizedExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    (ts.isBinaryExpression(parent) && isComma(parent) && parent.right === e)
  );
}

function isThis(n: ts.Node): boolean {
  return n.kind === ts.SyntaxKind.ThisKeyword;
}

function isAnd({ operatorToken }: ts.BinaryExpression): boolean {
  return operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
}

/** `a && b`, `a || b`, `a ?? b` */
function isLogical(e: ts.BinaryExpression): boolean {
  const { kind } = e.operatorToken;
  return (
    isAnd(e) || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken
  );
}

function isDirective(s: ts.Statement): boolean {
  return ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression);
}

function isAccess(e: ts.Node): e is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);
}

/** Is `e`, a part of the output, still in an optional chain? */
function isChained(e: ts.Node): boolean {
  while (ts.isPartiallyEmittedExpression(e)) e = e.expression;
  return (e.flags & ts.NodeFlags.OptionalChain) !== 0;
}

/** `UserOps` in `UserOps.label`, and `label` itself. Undefined for a member of a value. */
function rootOf(callee: ts.Expression): ts.Identifier | undefined {
  while (ts.isPropertyAccessExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee : undefined;
}

/**
 * What TypeScript narrows by a test of `e`: `a`, `this.b`, `a?.b`, `a[0]`, `a[key]`,
 * and `a` in `(a = b)`, `a!` and `(b, a)`.
 */
function referenceIn(e: ts.Expression): ts.Expression | undefined {
  if (isSyntheticNode(e)) return undefined;
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) {
    return referenceIn(e.expression);
  }
  if (ts.isBinaryExpression(e)) {
    switch (e.operatorToken.kind) {
      case ts.SyntaxKind.EqualsToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
        return referenceIn(e.left);
      case ts.SyntaxKind.CommaToken:
        return referenceIn(e.right);
      default:
        return undefined;
    }
  }
  if (ts.isIdentifier(e) || isThis(e) || ts.isMetaProperty(e)) return e;
  const isRead =
    ts.isPropertyAccessExpression(e) ||
    (ts.isElementAccessExpression(e) &&
      (ts.isStringLiteralLike(e.argumentExpression) ||
        ts.isNumericLiteral(e.argumentExpression) ||
        rootOf(e.argumentExpression) !== undefined));
  if (!isRead) return undefined;
  const { expression } = e;
  return expression.kind === ts.SyntaxKind.SuperKeyword || referenceIn(expression) ? e : undefined;
}
