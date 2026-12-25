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
 * arguments. The variable is declared in the nearest list of statements, or in
 * the arrow, class field or parameter that is run each time without one: a call
 * that runs the chain again, inside itself, has a variable of its own.
 *
 * The checked text (core's erased-expression.ts) stays one optional chain, for
 * TypeScript to give the result its `undefined` and to narrow `it` as it does for
 * a method. The function is handed along in it, and is called as a member of what
 * comes out:
 *
 *     it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x).trim()
 *
 * With `strictNullChecks` off a `?.` changes no type, and the text has `label(it, x).trim()`.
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
  cloneWithoutComments,
  eraseTo,
  hasStrictNullChecks,
  isLink,
  isOptionalLink,
  isSyntheticNode,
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
  /** `it?.constructor`, a function for any `it`: TypeScript narrows `it` by it. */
  readonly narrowing?: ts.Expression;
  /** Can the value be missing in a way that TypeScript has nothing to narrow for: `find(k)?.label()`? */
  readonly isUnsure: boolean;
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
  /** The bodies of arrow functions that are an expression. */
  private readonly bodies = new WeakSet<ts.Node>();

  constructor(private readonly ctx: MacroContextImpl) {}

  // -------------------------------------------------------------------------
  // On the way down
  // -------------------------------------------------------------------------

  /** Is `node` for {@link visit}? */
  concern(node: ts.Node): boolean {
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) this.bodies.add(node.body);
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
   * of the body of an arrow. `visit` is for what is in it.
   */
  visit(node: ts.Node, visit: Visit): ts.Node | ts.Node[] {
    if (this.bodies.delete(node)) return this.visitBody(node, visit);
    const chain = this.open[this.open.length - 1];
    if (chain?.cut?.at.expression === node) {
      return (chain.cut.tested ??= this.testedValue(chain, chain.cut, visit)).read();
    }
    return this.opensChain(node) ? this.visitChain(node, visit) : visit(node);
  }

  /**
   * `(u) => { var _it; return …; }`: a variable further out would keep the last
   * value that the arrow was called for.
   */
  private visitBody(body: ts.Node, visit: Visit): ts.Node | ts.Node[] {
    const names: ts.Identifier[] = [];
    const value = this.withList(names, () => this.visit(body, visit));
    if (names.length === 0 || Array.isArray(value)) return value;
    const f = this.ctx.factory;
    // A comment before it can end in a line break, which would end the `return`.
    const returned = eraseTo(f, value as ts.Expression, (e) => f.createParenthesizedExpression(e));
    return f.createBlock([this.declarationOf(names), f.createReturnStatement(returned)]);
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
    // Without `strictNullChecks` a `?.` adds nothing to a type: the call stays as it is, and
    // TypeScript narrows by an assertion function only where that is called by its own name.
    const { start, kept } =
      rewritten && hasStrictNullChecks(this.ctx.typeChecker)
        ? this.checkedStart(source, value, typeOf)
        : { kept: () => value };
    const on = callee?.on;
    const nullish = this.nullishTested(at, typeOf);
    // Each value it can have is one of the type's own: `?.` never finds it missing.
    if (nullish === "never") return { read: () => eraseTo(f, value, kept), start, on };

    const bare = skipErasures(value);
    const isName = ts.isIdentifier(bare) || bare.kind === ts.SyntaxKind.ThisKeyword;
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

  /** Can `e` be `undefined` because it is a chain that was cut short? A recovered type doesn't say. */
  private mayBeCutShort(e: ts.Expression, typeOf: TypeOf): boolean {
    const question = this.questionIn(e);
    return question !== undefined && this.mayBeMissing(question.expression, typeOf);
  }

  private mayBeMissing(e: ts.Expression, typeOf: TypeOf): boolean {
    const type = typeOf(e);
    return !type || this.isNullable(type) || this.mayBeCutShort(e, typeOf);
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
    if (ts.isIdentifier(bare) || bare.kind === ts.SyntaxKind.ThisKeyword) {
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
   * How the chain starts in the checked text, and `kept`: the value as the
   * function's argument.
   *
   * What TypeScript narrows (a name, a property) starts the chain, as written, and
   * is read again for the function. Any other value is written once, for the
   * function: a value that is a chain too would double the text for each `?.`.
   */
  private checkedStart(
    source: ts.Expression,
    value: ts.Expression,
    typeOf: TypeOf
  ): { readonly start?: CheckedStart; readonly kept: () => ts.Expression } {
    const f = this.ctx.factory;
    const narrowing = (e: ts.Expression, member: string): ts.Expression =>
      f.createPropertyAccessChain(e, f.createToken(ts.SyntaxKind.QuestionDotToken), member);
    const reference = referenceIn(source);
    const member = reference && this.functionOf(source, typeOf);
    if (member) {
      const start = { narrowing: narrowing(value, member), isUnsure: false };
      return { start, kept: () => f.createNonNullChain(this.known(reference)) };
    }
    const kept = (): ts.Expression => f.createNonNullChain(value);
    const isUnsure = this.mayBeMissing(source, typeOf);
    // Further back: `a` in `a?.find()?.label()`.
    for (let link = this.questionIn(source); link; link = this.questionIn(link.expression)) {
      // `a!?.b` can't be cut short, for TypeScript.
      const e = ts.isNonNullExpression(link.expression) ? undefined : referenceIn(link.expression);
      const member = e && this.functionOf(e, typeOf);
      // Whatever is tested further back in it is narrowed by this one too.
      if (member) return { start: { narrowing: narrowing(this.known(e), member), isUnsure }, kept };
    }
    return { start: isUnsure ? { isUnsure } : undefined, kept };
  }

  /** The name of a member that the value of `e` has if it is there, a function for any value. */
  private functionOf(e: ts.Expression, typeOf: TypeOf): string | undefined {
    const type = typeOf(e);
    if (!type) return undefined;
    const { typeChecker: checker, program } = this.ctx;
    const there = checker.getApparentType(checker.getNonNullableType(type));
    return FUNCTIONS_OF_ALL.find((name) => {
      const { declarations = [] } = checker.getPropertyOfType(there, name) ?? {};
      const isOfAll = (d: ts.Declaration): boolean =>
        program.isSourceFileDefaultLibrary(d.getSourceFile());
      return declarations.length > 0 && declarations.every(isOfAll);
    });
  }

  /** The reference `e` once more: `a!?.b` for `a?.b`, with no error of its own for what is before it. */
  private known(e: ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    if (ts.isParenthesizedExpression(e)) return this.known(e.expression);
    if (ts.isNonNullExpression(e)) return f.createNonNullChain(this.known(e.expression));
    if (!isAccess(e)) return preserveSourceMap(cloneOf(e), e);
    const type = this.checkedType(e.expression);
    const isKnown = type !== undefined && !this.isNullable(type);
    const before = this.known(e.expression);
    const on = isKnown ? before : f.createNonNullChain(before);
    const question = e.questionDotToken && f.createToken(ts.SyntaxKind.QuestionDotToken);
    const made = ts.isPropertyAccessExpression(e)
      ? f.createPropertyAccessChain(on, question, cloneOf(e.name))
      : f.createElementAccessChain(on, question, cloneOf(e.argumentExpression));
    return preserveSourceMap(made, e);
  }

  /**
   * `node`, a call that became `made`: a link of the chain in the checked text, as
   * the method is in the source.
   */
  finishCall(node: ts.Node, made: ts.Node | ts.Node[]): ts.Node | ts.Node[] {
    const { rewritten, cut } = this.open[this.open.length - 1] ?? {};
    const start = cut?.tested?.start;
    if (!start || rewritten !== node || Array.isArray(made)) return made;
    const { name } = rewritten.expression as ts.PropertyAccessExpression;
    const inChain = (value: ts.Expression): ts.Expression => this.asLink(value, start, name);
    return preserveSourceMap(eraseTo(this.ctx.factory, made as ts.Expression, inChain), node);
  }

  /**
   * `it?.constructor.toString().split("").reduce((f) => f, { label }).label(it!, x)`.
   * The members are ES5's.
   */
  private asLink(
    value: ts.Expression,
    { narrowing, isUnsure }: CheckedStart,
    name: ts.MemberName
  ): ts.Expression {
    const f = this.ctx.factory;
    const question = f.createToken(ts.SyntaxKind.QuestionDotToken);
    // As links of a chain: anywhere else the factory puts parentheses around one.
    const call = (on: ts.Expression, name: string, ...args: ts.Expression[]): ts.Expression =>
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
      const letters = call(call(narrowing, "toString"), "split", f.createStringLiteral(""));
      from = call(letters, "reduce", first, from);
    }
    if (isUnsure) from = call(from, "pop");
    const memberOf = (on: ts.Expression, member: ts.MemberName): ts.Expression =>
      f.createPropertyAccessChain(on, isUnsure ? question : undefined, cloneOf(member));
    if (!root || !ts.isCallExpression(value)) {
      const callee = preserveSourceMap(memberOf(from, name), name);
      return f.createCallChain(callee, undefined, undefined, [value]);
    }
    const within = (callee: ts.Expression): ts.Expression =>
      ts.isPropertyAccessExpression(callee)
        ? f.createPropertyAccessChain(within(callee.expression), undefined, callee.name)
        : memberOf(from, root);
    const callee = preserveSourceMap(within(value.expression), name);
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
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return e;
  const isRead =
    ts.isPropertyAccessExpression(e) ||
    (ts.isElementAccessExpression(e) &&
      (ts.isStringLiteralLike(e.argumentExpression) ||
        ts.isNumericLiteral(e.argumentExpression) ||
        ts.isIdentifier(e.argumentExpression)));
  if (!isRead) return undefined;
  const { expression } = e;
  return expression.kind === ts.SyntaxKind.SuperKeyword || referenceIn(expression) ? e : undefined;
}
