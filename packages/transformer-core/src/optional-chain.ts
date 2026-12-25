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
 * The checked text (core's erased-expression.ts) has `it?.constructor &&
 * label(it!, x).trim()`: TypeScript gives the result its `undefined`, and narrows
 * `it` in the arguments and by the result, as it does for `it?.label(x)`.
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
}

/** A chain written with its test in front: the parts of it. */
interface WrittenChain {
  readonly isMissing: ts.Expression;
  readonly test: CheckedTest;
  readonly rest: ts.Expression;
}

/** What the checked text has for the test. Without either part, nothing can be missing. */
interface CheckedTest {
  /** `it?.constructor`, a function for any `it`: TypeScript narrows `it` by it. */
  readonly narrowing?: ts.Expression;
  /** Can it be missing in a way that TypeScript has nothing to narrow for: `find(k)?.label()`? */
  readonly isUnsure: boolean;
}

/** The operators that TypeScript narrows an optional chain by. */
const NARROWING: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.InstanceOfKeyword,
]);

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
  private readonly written = new WeakMap<ts.Node, WrittenChain>();
  /** Of `o.m?.()`: the access `o.m`, whose object has to be kept for the call. */
  private callee: { readonly at: ts.Node; on?: () => ts.Expression } | undefined;
  /** The names to declare in each list of statements being visited, the innermost last. */
  private readonly lists: ts.Identifier[][] = [];
  /** Expressions that are run each time in no list of statements of their own. */
  private readonly runAlone = new WeakMap<ts.Node, "body" | "value">();

  constructor(private readonly ctx: MacroContextImpl) {}

  // -------------------------------------------------------------------------
  // On the way down
  // -------------------------------------------------------------------------

  /** Is `node` for {@link visit}? Notes the values in it that will be. */
  concern(node: ts.Node): boolean {
    this.findRunAlone(node);
    return (
      this.runAlone.has(node) ||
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
   * of an expression that is run alone. `visit` is for what is in it.
   */
  visit(node: ts.Node, visit: Visit): ts.Node | ts.Node[] {
    const alone = this.runAlone.get(node);
    if (alone) {
      this.runAlone.delete(node);
      return this.visitAlone(node as ts.Expression, alone, visit);
    }
    const cut = this.open[this.open.length - 1]?.cut;
    if (cut?.at.expression === node) {
      return (cut.tested ??= this.testedValue(cut.at, cut.typeOf, visit)).read();
    }
    return this.opensChain(node) ? this.visitChain(node, visit) : visit(node);
  }

  private findRunAlone(node: ts.Node): void {
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) this.runAlone.set(node.body, "body");
    const isValue = (e: ts.Expression | undefined): void => {
      if (e) this.runAlone.set(e, "value");
    };
    if (ts.isPropertyDeclaration(node)) isValue(node.initializer);
    if (!ts.isParameter(node)) return;
    const areValues = (declared: ts.ParameterDeclaration | ts.BindingElement): void => {
      isValue(declared.initializer);
      if (ts.isIdentifier(declared.name)) return;
      for (const element of declared.name.elements) {
        if (ts.isOmittedExpression(element)) continue;
        const { propertyName } = element;
        if (propertyName && ts.isComputedPropertyName(propertyName)) {
          isValue(propertyName.expression);
        }
        areValues(element);
      }
    };
    areValues(node);
  }

  /** `(u) => { var _it; return …; }`, and `(() => { var _it; return …; })()` for a value. */
  private visitAlone(
    node: ts.Expression,
    alone: "body" | "value",
    visit: Visit
  ): ts.Node | ts.Node[] {
    const names: ts.Identifier[] = [];
    const value = this.withList(names, () => this.visit(node, visit));
    if (names.length === 0 || Array.isArray(value)) return value;
    const f = this.ctx.factory;
    const returned = f.createReturnStatement(value as ts.Expression);
    const body = f.createBlock([this.declarationOf(names), returned]);
    if (alone === "body") return body;
    // Neither of these can have an `await` or `yield` in it.
    const arrow = f.createArrowFunction(undefined, undefined, [], undefined, undefined, body);
    const called = f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, []);
    return preserveSourceMap(
      eraseTo(f, called, () => value as ts.Expression),
      node
    );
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
    return this.write(last, cut.at, cut.typeOf, cut.tested.isMissing, visited as ts.Expression);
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
    if (!(call.flags & ts.NodeFlags.OptionalChain) || !isLink(call.expression)) return;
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

  private testedValue(at: ChainLink, typeOf: TypeOf, visit: Visit): Tested {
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
    const on = callee?.on;
    const nullish = this.nullishTested(at, typeOf);
    // Each value it can have is one of the type's own: `?.` never finds it missing.
    if (nullish === "never") return { read: () => value };

    const bare = skipErasures(value);
    const isName = ts.isIdentifier(bare) || bare.kind === ts.SyntaxKind.ThisKeyword;
    const name = isName ? undefined : this.variable("_it");
    const again = (): ts.Expression => (name ? f.createIdentifier(name) : cloneOf(bare));
    const tested = name ? f.createAssignment(f.createIdentifier(name), value) : again();
    const isMissing = f.createBinaryExpression(
      name ? f.createParenthesizedExpression(tested) : tested,
      nullish === "either"
        ? ts.SyntaxKind.EqualsEqualsToken
        : ts.SyntaxKind.EqualsEqualsEqualsToken,
      nullish === "undefined" ? f.createIdentifier("undefined") : f.createNull()
    );
    // TypeScript knows that it is there where the test in the checked text says so.
    const isKnown = typeOf(source) !== undefined && this.isNarrowedBy(source, typeOf);
    const read = (): ts.Expression =>
      preserveSourceMap(
        eraseTo(f, again(), () => (isKnown ? value : f.createNonNullExpression(value))),
        source
      );
    return { isMissing, read, on };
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
        both === "null"
          ? "use 'undefined' for a missing one, or the type's own empty value alone"
          : "use 'null' for a missing one, or the type's own empty value alone"
      )
      .emit();
  }

  /** Can `e` be `undefined` because it is a chain that was cut short? A recovered type doesn't say. */
  private mayBeCutShort(e: ts.Expression, typeOf: TypeOf): boolean {
    const question = questionOf(e);
    return question !== undefined && this.mayBeMissing(question.expression, typeOf);
  }

  private mayBeMissing(e: ts.Expression, typeOf: TypeOf): boolean {
    const type = typeOf(e);
    if (!type) return true;
    const { declared } = nullishOf(this.ctx.program, type);
    return declared.null || declared.undefined || this.mayBeCutShort(e, typeOf);
  }

  // -------------------------------------------------------------------------
  // On the way up
  // -------------------------------------------------------------------------

  /**
   * `visited` is `node` with its children visited, and has the chain's flag if
   * `node` has it. A link that no `?.` is left before is no part of a chain any
   * more: TypeScript's own emit fails on one that says it is.
   */
  finish(node: ts.Node, visited: ts.Node): ts.Node {
    let out = visited;
    if (isOptionalLink(out) || (ts.isNonNullExpression(out) && isChained(out))) {
      const isCut = this.isCut(node);
      const { on } = (isCut && this.open[this.open.length - 1]?.cut?.tested) || {};
      if (on && ts.isCallExpression(out)) return this.callOn(out, on);
      const question = isLink(out) ? out.questionDotToken : undefined;
      if (isCut || (!question && !isChained(out.expression))) out = this.plain(out);
    }
    if (this.callee?.at === node && isAccess(out)) return this.keepObject(out, this.callee);
    if (ts.isBinaryExpression(out) && ts.isBinaryExpression(node)) {
      return this.finishComparison(node, out);
    }
    if (ts.isSwitchStatement(out)) {
      const { expression } = node as ts.SwitchStatement;
      const value = this.asNarrowing(expression, out.expression);
      return this.ctx.factory.updateSwitchStatement(out, value, out.caseBlock);
    }
    if (ts.isDeleteExpression(out)) return this.finishDelete(node as ts.DeleteExpression, out);
    if (ts.isCallExpression(node)) this.checkParentheses(node, node.expression);
    if (ts.isTaggedTemplateExpression(node)) this.checkParentheses(node, node.tag);
    return out;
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
    return ts.setTextRange(ts.setOriginalNode(made, link), link);
  }

  /** `o.m?.(x)` after its test: `_m.call(o, x)`, for `m` to have its `this`. */
  private callOn(call: ts.CallExpression, on: () => ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    const js = f.createCallExpression(
      f.createPropertyAccessExpression(call.expression, "call"),
      undefined,
      [on(), ...call.arguments]
    );
    return preserveSourceMap(
      eraseTo(f, js, () => this.plain(call)),
      call
    );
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
    const kept = eraseTo(
      f,
      f.createParenthesizedExpression(f.createAssignment(f.createIdentifier(name), object)),
      () => object
    );
    return ts.isPropertyAccessExpression(access)
      ? f.updatePropertyAccessExpression(access, kept, access.name)
      : f.updateElementAccessExpression(access, kept, access.argumentExpression);
  }

  /** The chain that ends in `last`, whose links after the test are `rest`. */
  private write(
    last: ChainLink,
    at: ChainLink,
    typeOf: TypeOf,
    isMissing: ts.Expression,
    rest: ts.Expression
  ): ts.Expression {
    const f = this.ctx.factory;
    const test = this.checkedTest(at, typeOf);
    this.written.set(last, { isMissing, test, rest });
    const js = f.createConditionalExpression(
      isMissing,
      undefined,
      f.createIdentifier("undefined"),
      undefined,
      rest
    );
    const asChecked = (value: ts.Expression): ts.Expression => {
      const then = ts.isConditionalExpression(value) ? value.whenFalse : value;
      const isThere = this.isThere(test);
      return isThere ? f.createParenthesizedExpression(f.createLogicalAnd(isThere, then)) : then;
    };
    return preserveSourceMap(eraseTo(f, js, asChecked), last);
  }

  /** `delete it?.label().k`: `true` when there is no `it`, as in JavaScript. */
  private finishDelete(node: ts.DeleteExpression, visited: ts.DeleteExpression): ts.Expression {
    const chain = this.written.get(withoutCasts(node.expression));
    if (!chain) return visited;
    const f = this.ctx.factory;
    const js = f.createConditionalExpression(
      chain.isMissing,
      undefined,
      f.createTrue(),
      undefined,
      f.createDeleteExpression(chain.rest)
    );
    const asChecked = (value: ts.Expression): ts.Expression => {
      const deleted = ts.isConditionalExpression(value) ? value.whenFalse : value;
      const isThere = this.isThere(chain.test);
      return isThere
        ? f.createConditionalExpression(isThere, undefined, deleted, undefined, f.createTrue())
        : deleted;
    };
    return preserveSourceMap(eraseTo(f, js, asChecked), node);
  }

  /**
   * TypeScript narrows `it` by `it?.kind() === "admin"`, by a `typeof` or an
   * `instanceof` of the chain, and by a `switch` on it: each depends on the
   * chain being one. So there the checked text has a chain too, on `it`.
   */
  finishComparison(node: ts.BinaryExpression, visited: ts.BinaryExpression): ts.BinaryExpression {
    if (!NARROWING.has(node.operatorToken.kind)) return visited;
    const left = this.asNarrowing(node.left, visited.left);
    const right = this.asNarrowing(node.right, visited.right);
    return this.ctx.factory.updateBinaryExpression(visited, left, visited.operatorToken, right);
  }

  private asNarrowing(source: ts.Expression, visited: ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    let e = withoutParentheses(source);
    const isTypeof = ts.isTypeOfExpression(e);
    if (ts.isTypeOfExpression(e)) e = withoutParentheses(e.expression);
    const chain = this.written.get(e);
    if (!chain?.test.narrowing) return visited;
    const kept = this.asChain(chain, chain.test.narrowing);
    return preserveSourceMap(
      eraseTo(f, visited, () => (isTypeof ? f.createTypeOfExpression(kept) : kept)),
      source
    );
  }

  /**
   * An optional chain on `it` that has the type of `rest`, which is an argument
   * in it: `it?.constructor.toString().split("").map((): never => 0 as never)
   * .reduce((p) => p, rest)`. The empty array's `never` leaves only the generic
   * `reduce`. The members are ES5's.
   */
  private asChain({ test, rest }: WrittenChain, narrowing: ts.Expression): ts.Expression {
    const f = this.ctx.factory;
    const call = (on: ts.Expression, name: string, ...args: ts.Expression[]): ts.Expression =>
      f.createCallChain(
        f.createPropertyAccessChain(on, undefined, name),
        undefined,
        undefined,
        args
      );
    const never = f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword);
    const arrow = (params: string[], body: ts.Expression): ts.Expression =>
      f.createArrowFunction(
        undefined,
        undefined,
        params.map((name) => f.createParameterDeclaration(undefined, undefined, name)),
        undefined,
        undefined,
        body
      );
    const letters = call(call(cloneOf(narrowing), "toString"), "split", f.createStringLiteral(""));
    const none = call(
      letters,
      "map",
      arrow([], f.createAsExpression(f.createNumericLiteral(0), never))
    );
    const value = test.isUnsure ? f.createLogicalAnd(this.trueOrUndefined(), rest) : rest;
    return call(none, "reduce", arrow(["p"], f.createIdentifier("p")), value);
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
  // The test in the checked text
  // -------------------------------------------------------------------------

  /** What tells TypeScript that the chain is cut short at `at`, and what isn't missing after it. */
  private checkedTest(at: ChainLink, typeOf: TypeOf): CheckedTest {
    const f = this.ctx.factory;
    let isUnsure = false;
    let isTested = true;
    let e: ts.Expression = at.expression;
    for (;;) {
      if (isTested && this.isNarrowedBy(e, typeOf)) {
        // Whatever is tested further back in it is narrowed by this one too.
        const question = f.createToken(ts.SyntaxKind.QuestionDotToken);
        const read = f.createPropertyAccessChain(cloneOf(e), question, "constructor");
        return { narrowing: preserveSourceMap(read, e), isUnsure };
      }
      if (isTested && !isUnsure) isUnsure = this.mayBeMissing(at.expression, typeOf);
      if (!isOptionalLink(e)) return { isUnsure };
      // `a!?.b` can't be cut short, for TypeScript.
      isTested = e.questionDotToken !== undefined && !ts.isNonNullExpression(e.expression);
      e = skipNonNull(e.expression);
    }
  }

  /** `it?.constructor` and what else there is to test, none of it ever run. */
  private isThere({ narrowing, isUnsure }: CheckedTest): ts.Expression | undefined {
    if (!narrowing) return isUnsure ? this.trueOrUndefined() : undefined;
    const isNarrowed = cloneOf(narrowing);
    return isUnsure
      ? this.ctx.factory.createLogicalAnd(isNarrowed, this.trueOrUndefined())
      : isNarrowed;
  }

  /** In a form that TypeScript doesn't take for a condition with one outcome. */
  private trueOrUndefined(): ts.Expression {
    const f = this.ctx.factory;
    const either = f.createUnionTypeNode([
      f.createLiteralTypeNode(f.createTrue()),
      f.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
    ]);
    const unknown = f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
    const value = f.createAsExpression(f.createNumericLiteral(0), unknown);
    return f.createParenthesizedExpression(f.createAsExpression(value, either));
  }

  /** Does TypeScript narrow `e` where `e?.constructor` is tested, and is that a function if `e` is there? */
  private isNarrowedBy(e: ts.Expression, typeOf: TypeOf): boolean {
    if (isSyntheticNode(e) || !isReference(e)) return false;
    const type = typeOf(e);
    if (!type) return true;
    const { typeChecker: checker, program } = this.ctx;
    const there = checker.getApparentType(checker.getNonNullableType(type));
    const { declarations = [] } = checker.getPropertyOfType(there, "constructor") ?? {};
    return (
      declarations.length > 0 &&
      declarations.every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))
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

function withoutParentheses(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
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

/** Something that TypeScript narrows: `a`, `this.b`, `a?.b`, `a[0]`, `a[key]`. */
function isReference(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return isReference(e.expression);
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isPropertyAccessExpression(e)) {
    return e.expression.kind === ts.SyntaxKind.SuperKeyword || isReference(e.expression);
  }
  return (
    ts.isElementAccessExpression(e) &&
    (ts.isStringLiteralLike(e.argumentExpression) ||
      ts.isNumericLiteral(e.argumentExpression) ||
      ts.isIdentifier(e.argumentExpression)) &&
    isReference(e.expression)
  );
}
