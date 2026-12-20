/**
 * Compiling a library's `pipe(data, ...steps)` into one loop (PEP-068).
 *
 * A library declares, from its own `./macros` entry, which of its exports
 * are lazy pipeline steps:
 *
 * ```ts
 * defineLazyPipe({
 *   module: "remeda",
 *   pipe: "pipe",
 *   steps: { map: "map", filter: "filter", take: "take", find: "find", first: "first" },
 *   semantics: "remeda",
 * });
 * ```
 *
 * That registers an expression macro for the export `pipe` of `module`. A call
 * is compiled only when the result provably behaves like the library's
 * runtime `pipe` — same results, same callback calls in the same order with
 * the same arguments. Anything else is left as written: an unrecognised step
 * (it may be lazy at runtime and fuse with its neighbours), a callback whose
 * parameters can't be read statically, a value whose array-ness the checker
 * can't decide, a spread argument, an `await`/`yield` that would move into
 * the loop.
 *
 * Identity: a step argument counts only when its callee resolves through the
 * checker to a declaration of `module` with that name (`declaredExportOf`),
 * so the file's imports decide what `map` means (CLAUDE.md "What a name means
 * in a file"); the table is keyed by (module, declared name), the identity
 * macros are registered under, never by the name written at the call site.
 *
 * The "remeda" semantics, from remeda 2.60's `pipe.ts` and
 * `internal/fusedSequence.ts` (case study F19):
 *
 * - A non-lazy function is called on the value.
 * - A lazy function that is alone (the next function is missing or not lazy),
 *   or reducing (`find`, `first`), is called on the value: on an array it
 *   runs whole; on another iterable a one-step item-by-item run.
 * - On an array, a run of lazy functions that has no stoppable step before
 *   its first reducing one runs each step whole, one after another.
 * - Otherwise the run is fused: `for...of` over the value; each step counts
 *   its own index; a callback whose `length` is 0 or more than 2 also gets
 *   the items that reached its step so far; `take(n)` stops the run when an
 *   item reaches it with `!(remaining >= 1)` and marks the run done when its
 *   count drops below 1; a reducing step ends the run and its result is the
 *   first item it emits (`undefined` if none).
 * - Every step is dual (remeda's `purry`): `map(v, f)` runs the same
 *   implementation as `map(f)(v)`. The compiled code calls a step run whole
 *   data-first, the form TypeScript can type outside `pipe`.
 */

import * as ts from "typescript";
import {
  declaredExportOf,
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  portableTypeNode,
  PORTABLE_NODE_BUILDER_FLAGS,
  typeToPortableTypeNode,
} from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";

/** The step kinds the emitter implements. */
export type LazyStepKind = "map" | "filter" | "take" | "find" | "first";

/** The pipe behaviours the emitter implements. */
export type LazyPipeSemantics = "remeda";

export interface LazyPipeDeclaration {
  /** The package that exports `pipe` and the steps (its package.json `name`). */
  readonly module: string;
  /** The export name of the library's pipe function. */
  readonly pipe: string;
  /** Export name → the step kind it is. */
  readonly steps: Readonly<Record<string, LazyStepKind>>;
  readonly semantics: LazyPipeSemantics;
}

const STEP_KINDS: ReadonlySet<string> = new Set(["map", "filter", "take", "find", "first"]);

/** Register the macro that compiles `declaration.pipe` calls. */
export function defineLazyPipe(declaration: LazyPipeDeclaration): void {
  if (declaration.semantics !== "remeda") {
    throw new Error(`defineLazyPipe: unknown semantics '${String(declaration.semantics)}'`);
  }
  for (const [name, kind] of Object.entries(declaration.steps)) {
    if (!STEP_KINDS.has(kind)) {
      throw new Error(`defineLazyPipe: step '${name}' has unknown kind '${String(kind)}'`);
    }
  }
  globalRegistry.register(
    defineExpressionMacro({
      name: declaration.pipe,
      module: declaration.module,
      description: `Compile ${declaration.module}'s ${declaration.pipe}() into one loop (PEP-068)`,
      expand(ctx, call) {
        const out = compilePipe(ctx, call, declaration);
        if (typeof out === "string") {
          logSkip(ctx, call, out);
          return call;
        }
        return out;
      },
    })
  );
}

function logSkip(ctx: MacroContext, call: ts.CallExpression, reason: string): void {
  const env = typeof process !== "undefined" ? process.env : undefined;
  if (!env?.TYPESUGAR_VERBOSE) return;
  const sf = ctx.sourceFile;
  let where = sf.fileName;
  if (call.pos >= 0) {
    const { line } = sf.getLineAndCharacterOfPosition(call.getStart(sf));
    where += `:${line + 1}`;
  }
  console.log(`[typesugar] ${where}: pipe() left as written: ${reason}`);
}

// ============================================================================
// Steps
// ============================================================================

/** A callback the loop can call directly. */
interface Callback {
  /** The callback as written; the walk binds it to a const before the loop. */
  readonly callee: ts.Expression;
  /** remeda's `canReadData`: the callback's `length` is 0 or more than 2. */
  readonly getsData: boolean;
  /** How many leading arguments it can observe (Infinity with a rest parameter). */
  readonly observes: number;
  /** The type the step gives it (see `contextualSignature`), when known. */
  readonly signature?: SignatureNode;
}

/**
 * A callback's contextual signature in the source, as a function type node
 * this file can name, with its first `n` parameters (a `this` parameter
 * kept); undefined when it can't be written.
 */
type SignatureNode = (n: number) => ts.FunctionTypeNode | undefined;

type Step =
  | {
      readonly kind: "map" | "filter" | "find";
      readonly fn: Callback;
      readonly source: ts.CallExpression;
    }
  | { readonly kind: "take"; readonly count: ts.Expression; readonly source: ts.CallExpression }
  | { readonly kind: "first"; readonly source: ts.CallExpression }
  | { readonly kind: "plain"; readonly fn: ts.Expression };

const isLazy = (s: Step): boolean => s.kind !== "plain";
const isStoppable = (s: Step): boolean =>
  s.kind === "take" || s.kind === "find" || s.kind === "first";
const isReducing = (s: Step): boolean => s.kind === "find" || s.kind === "first";

function skipParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function isFunctionLiteral(e: ts.Expression): e is ts.ArrowFunction | ts.FunctionExpression {
  const inner = skipParens(e);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner);
}

/** Does `fn`'s own body (not nested functions) read `arguments`? */
function readsArguments(fn: ts.SignatureDeclaration): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === "arguments") {
      found = true;
      return;
    }
    // An arrow shares its parent's `arguments`; other functions have their own.
    if (n !== fn && ts.isFunctionLike(n) && !ts.isArrowFunction(n)) return;
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn, visit);
  return found;
}

/**
 * The function declaration a callback expression is, when it can be read
 * statically: a function literal, or an identifier bound to a `const`
 * function literal or a function declaration.
 */
function functionOf(
  ctx: MacroContext,
  e: ts.Expression
): ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | undefined {
  const inner = skipParens(e);
  if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) return inner;
  if (!ts.isIdentifier(inner) || isSyntheticNode(inner)) return undefined;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = ctx.typeChecker.getSymbolAtLocation(inner);
  } catch {
    return undefined;
  }
  const decls = symbol?.getDeclarations();
  if (!decls || decls.length !== 1) return undefined;
  const decl = decls[0];
  // A function declaration is a binding: if the file assigns to it, the
  // function called may not be this one.
  if (ts.isFunctionDeclaration(decl) && decl.body && !isAssigned(ctx, symbol!)) return decl;
  if (
    ts.isVariableDeclaration(decl) &&
    decl.initializer &&
    ts.isVariableDeclarationList(decl.parent) &&
    decl.parent.flags & ts.NodeFlags.Const &&
    isFunctionLiteral(decl.initializer)
  ) {
    return skipParens(decl.initializer) as ts.ArrowFunction | ts.FunctionExpression;
  }
  return undefined;
}

/** Is `symbol` the target of an assignment anywhere in the file? */
function isAssigned(ctx: MacroContext, symbol: ts.Symbol): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(skipParens(n.left))
    ) {
      try {
        if (ctx.typeChecker.getSymbolAtLocation(skipParens(n.left)) === symbol) found = true;
      } catch {
        found = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(ctx.sourceFile);
  return found;
}

function readCallback(ctx: MacroContext, e: ts.Expression): Callback | string {
  const fn = functionOf(ctx, e);
  if (!fn) {
    return "a callback that isn't a function literal or a const-bound one (its runtime `length` decides what remeda passes)";
  }
  if (readsArguments(fn)) return "a callback that reads `arguments`";
  // A `this` parameter is not a parameter at run time (`Function.length`
  // doesn't count it, and it takes no argument).
  const params = fn.parameters.filter((p) => !isThisParameter(p));
  // Function.prototype.length: parameters before the first optional, defaulted or rest one.
  let length = 0;
  for (const p of params) {
    if (p.dotDotDotToken || p.initializer || p.questionToken) break;
    length++;
  }
  const observes = params.some((p) => p.dotDotDotToken) ? Infinity : params.length;
  const getsData = length === 0 || length > 2;
  // remeda passes a sentinel as `data` when the callback doesn't get it; one
  // that can still observe a third argument would see a value we can't make.
  if (!getsData && observes > 2) {
    return "a callback that can read a third argument (an optional, defaulted or rest parameter), which remeda passes as a sentinel";
  }
  return {
    callee: e,
    getsData,
    observes,
    signature: contextualSignature(ctx, e),
  };
}

/**
 * Does every name `type` uses resolve where `at` is? Names the node binds
 * itself (its type parameters, `infer` names) and names inside `import()`
 * types (resolved from the module) are skipped.
 *
 * This asks whether the name is in scope there, which is what decides
 * whether the compiled code compiles. It doesn't check the name means the
 * same declaration (an outer `Box` shadowed by one inside a callback): the
 * checker's node builder doesn't say which symbol it printed. That case
 * gives an error in the compiled code, not a hidden one.
 */
function namesResolveAt(ctx: MacroContext, type: ts.TypeNode, at: ts.Node): boolean {
  if (isSyntheticNode(at)) return true;
  const bound = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isTypeParameterDeclaration(n)) bound.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(type);
  const leftmost = (n: ts.EntityName | ts.Expression): ts.Identifier | undefined =>
    ts.isIdentifier(n)
      ? n
      : ts.isQualifiedName(n)
        ? leftmost(n.left)
        : ts.isPropertyAccessExpression(n)
          ? leftmost(n.expression)
          : undefined;
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    let id: ts.Identifier | undefined;
    let meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    if (ts.isImportTypeNode(n)) {
      n.typeArguments?.forEach(visit);
      return;
    }
    if (ts.isTypeReferenceNode(n)) id = leftmost(n.typeName);
    else if (ts.isExpressionWithTypeArguments(n)) id = leftmost(n.expression);
    else if (ts.isTypeQueryNode(n)) {
      id = leftmost(n.exprName);
      meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
    }
    if (id && !bound.has(id.text)) {
      try {
        if (!ctx.typeChecker.resolveName(id.text, at, meaning, false)) ok = false;
      } catch (err) {
        ctx.reportWarning(
          at,
          `pipe(): could not resolve '${id.text}' here (${String(err)}); the call is left as written`
        );
        ok = false;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(type);
  return ok;
}

/** Does the checker report an error inside `node`'s span? */
function hasErrorWithin(ctx: MacroContext, node: ts.Node): boolean {
  if (isSyntheticNode(node)) return false;
  const start = node.getStart(ctx.sourceFile);
  try {
    return ctx.program
      .getSemanticDiagnostics(ctx.sourceFile)
      .some(
        (d) =>
          d.category === ts.DiagnosticCategory.Error &&
          d.start !== undefined &&
          d.start >= start &&
          d.start < node.end
      );
  } catch (err) {
    ctx.reportWarning(
      node,
      `pipe(): could not type-check this call (${String(err)}); it is compiled anyway`
    );
    return false;
  }
}

function isThisParameter(p: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(p.name) && p.name.text === "this";
}

/**
 * The type `e` has where it is written in the source: the call signature of
 * its contextual type (`map`'s parameter type, instantiated for this call:
 * remeda's `(value: User, index: number, data: readonly [User, ...User[]]) => number`).
 *
 * The compiled code binds the callback to a const outside that call, so the
 * const is declared with this type: the callback's parameters get the types
 * they had (no implicit `any`), and the callback is still checked against
 * the step, return type and any parameter the user annotated included, as
 * the source was. Written by the checker's node builder, as this file can
 * name it (core's `portableTypeNode`); undefined when the contextual type
 * isn't one signature or can't be written, and the caller falls back to
 * `withParameterTypes`.
 */
function contextualSignature(ctx: MacroContext, e: ts.Expression): SignatureNode | undefined {
  const inner = skipParens(e);
  if (isSyntheticNode(inner)) return undefined;
  const checker = ctx.typeChecker;
  const warn = (err: unknown) =>
    ctx.reportWarning(
      inner,
      `pipe(): could not read this callback's type in the call (${String(err)}); ` +
        `the compiled code declares it without that type`
    );
  let signature: ts.Signature | undefined;
  try {
    const signatures = checker.getContextualType(inner)?.getCallSignatures() ?? [];
    signature = signatures.length === 1 ? signatures[0] : undefined;
  } catch (err) {
    warn(err);
    return undefined;
  }
  if (!signature) return undefined;
  const sig = signature;
  return (n) => {
    let node: ts.SignatureDeclaration | undefined;
    try {
      node = checker.signatureToSignatureDeclaration(
        sig,
        ts.SyntaxKind.FunctionType,
        inner,
        PORTABLE_NODE_BUILDER_FLAGS
      );
    } catch (err) {
      warn(err);
      return undefined;
    }
    if (!node || !ts.isFunctionTypeNode(node)) return undefined;
    const thisParams = node.parameters.filter(isThisParameter);
    const params = node.parameters.filter((p) => !isThisParameter(p));
    const cut =
      n >= params.length
        ? node
        : ts.factory.createFunctionTypeNode(
            node.typeParameters,
            [...thisParams, ...params.slice(0, n)],
            node.type
          );
    const portable = portableTypeNode(ctx.program, checker, ctx.sourceFile, cut);
    return portable && ts.isFunctionTypeNode(portable) ? portable : undefined;
  };
}

function readStep(ctx: MacroContext, arg: ts.Expression, decl: LazyPipeDeclaration): Step | string {
  if (isFunctionLiteral(arg)) return { kind: "plain", fn: arg };
  const call = skipParens(arg);
  if (!ts.isCallExpression(call)) return "a step that isn't a call of a declared step function";
  const id = declaredExportOf(ctx.typeChecker, call.expression);
  const kind = id && id.module === decl.module ? decl.steps[id.name] : undefined;
  if (!kind) return "a step that isn't a call of a declared step function";
  if (call.arguments.some(ts.isSpreadElement)) return "a step called with a spread argument";
  // The compiled code calls the step in another form (data-first) or not at
  // all (fused), so explicit type arguments would be dropped, and with them
  // any error they give.
  if (call.typeArguments) return "a step with type arguments";
  const n = call.arguments.length;
  switch (kind) {
    case "map":
    case "filter":
    case "find": {
      if (n !== 1) return `a ${kind} step with ${n} arguments`;
      const fn = readCallback(ctx, call.arguments[0]);
      return typeof fn === "string" ? fn : { kind, fn, source: call };
    }
    case "take":
      if (n !== 1) return `a take step with ${n} arguments`;
      return { kind, count: call.arguments[0], source: call };
    case "first":
      if (n !== 0) return `a first step with ${n} arguments`;
      return { kind, source: call };
  }
}

// ============================================================================
// The walk and the emitted code
// ============================================================================

function compilePipe(
  ctx: MacroContext,
  call: ts.CallExpression,
  decl: LazyPipeDeclaration
): ts.Expression | string {
  // The callee must BE the declared pipe: the registry also matches a call
  // by its local name (`import { take as pipe }`), which imports don't mean.
  const callee = declaredExportOf(ctx.typeChecker, call.expression);
  if (callee?.module !== decl.module || callee.name !== decl.pipe) {
    return `the callee is not ${decl.module}'s ${decl.pipe}`;
  }
  const args = call.arguments;
  if (args.length < 2) return "no steps";
  if (args.some(ts.isSpreadElement)) return "a spread argument";
  if (args.some((a) => findSuspension(a))) return "an await or yield would move into the loop";
  if (isSyntheticNode(args[0])) return "the input is macro-generated";

  const steps: Step[] = [];
  for (const a of args.slice(1)) {
    const s = readStep(ctx, a, decl);
    if (typeof s === "string") return s;
    steps.push(s);
  }
  // A callback with no one contextual signature can't be declared with the
  // type its step gives it, and then nothing in the compiled code checks it
  // against the step. In code that type-checks that doesn't happen in
  // practice, so look for the reason: an error in the call, which the
  // compiled code would hide, is kept by leaving the call as written.
  // (Only then: it asks for the file's diagnostics, which the checker caches.)
  const unsigned = steps.some(
    (s) => s.kind !== "plain" && s.kind !== "take" && s.kind !== "first" && !s.fn.signature
  );
  if (unsigned && hasErrorWithin(ctx, call)) return "the call has a type error";

  const f = ts.factory;
  const statements: ts.Statement[] = [];
  let nameIdx = 0;
  const name = (p: string) => ctx.generateUniqueName(`pipe_${p}${nameIdx++}`);
  const constant = (init: ts.Expression, prefix: string, type?: ts.TypeNode): ts.Identifier => {
    const id = name(prefix);
    statements.push(
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(id, undefined, type, init)],
          ts.NodeFlags.Const
        )
      )
    );
    return id;
  };

  // Evaluate the input and every step argument once, in source order, before
  // any step runs, as the call `pipe(input, map(f), take(n))` does. (The
  // library's step calls themselves, `map(f)`, only build closures.) Each
  // callback is bound to a const and called through it, so its node stays
  // where it was written, unchanged.
  //
  // A callback is moved out of the call that typed it (contextual typing), so
  // its const is declared with that type, cut to the parameters the callback
  // can observe (the loop passes it only those). Without the type, a
  // literal's unannotated parameters get theirs from the checker
  // (`withParameterTypes`).
  //
  // Every type written into the compiled code is kept in `written`, to check
  // at the end that the names in it mean something where the call is.
  const written: ts.TypeNode[] = [];
  const settle = (e: ts.Expression, prefix: string, type?: ts.TypeNode): ts.Expression => {
    const inner = skipParens(e);
    if (ts.isNumericLiteral(inner) || (ts.isIdentifier(inner) && inner.text === "Infinity"))
      return e;
    if (type) written.push(type);
    return constant(type ? e : withParameterTypes(ctx, e, written), prefix, type);
  };
  let value = constant(args[0], "input");
  const settled: Step[] = steps.map((s) => {
    switch (s.kind) {
      case "plain":
        // Called with the value whatever its parameters, as `pipe` calls it.
        return { kind: "plain", fn: settle(s.fn, "fn", contextualSignature(ctx, s.fn)?.(1)) };
      case "take":
        return { ...s, count: settle(s.count, "n") };
      case "first":
        return s;
      default:
        return {
          ...s,
          fn: { ...s.fn, callee: settle(s.fn.callee, "fn", s.fn.signature?.(s.fn.observes)) },
        };
    }
  });

  /**
   * A step run whole on a value. A plain function is called on it; a library
   * step is called data-first, `map(v, f)`: under the "remeda" semantics
   * every step is dual (remeda's `purry`), and the data-first call runs the
   * same implementation the data-last `map(f)(v)` does. Data-first is the
   * form TypeScript can type: remeda's data-last overloads infer the input
   * type only from `pipe`'s context, which the compiled code doesn't have.
   */
  const whole = (s: Step, v: ts.Expression): ts.Expression => {
    if (s.kind === "plain") return f.createCallExpression(s.fn, undefined, [v]);
    const stepArgs =
      s.kind === "take" ? [s.count] : s.kind === "first" ? [] : [wholeCallback(s.fn)];
    return f.createCallExpression(s.source.expression, undefined, [v, ...stepArgs]);
  };
  /**
   * A callback passed to a step run whole. One that reads the step's data
   * (a third parameter) has that parameter's type from the data-last form,
   * where remeda types it as a non-empty prefix of the input; the
   * data-first form passes the whole input, typed as the input, which that
   * type doesn't admit. So it is passed as a function of its first two
   * parameters, which the data-first call can type: asserted to its
   * signature cut to two parameters, or, without one,
   * `typeof fn extends (value: infer A, index: infer B, ...rest: any[]) => infer R ? (value: A, index: B) => R : never`
   * (no global type names, which a file could shadow). The callback itself
   * was checked against the step where its const is declared. Erased from
   * the JavaScript.
   */
  const wholeCallback = (fn: Callback): ts.Expression => {
    if (fn.observes < 3 || !ts.isIdentifier(fn.callee)) return fn.callee;
    const signature = fn.signature?.(2);
    if (signature) written.push(signature);
    return f.createAsExpression(fn.callee, signature ?? firstTwoParameters(fn.callee.text));
  };
  /**
   * `Array.isArray(v) ? whenArray(v) : otherwise(it)`, as `pipe` decides at
   * runtime (types can lie, so the check stays). `it` is a second name for
   * the same value: the check narrows `v` alone, so the item-by-item branch
   * reads the value at its own type, not as `never` when the type is an
   * array.
   */
  const byArrayness = (
    v: ts.Identifier,
    whenArray: (v: ts.Identifier) => ts.Expression,
    otherwise: (it: ts.Identifier) => ts.Expression
  ): ts.Expression => {
    const it = constant(v, "it");
    return f.createConditionalExpression(
      f.createCallExpression(
        f.createPropertyAccessExpression(f.createIdentifier("Array"), "isArray"),
        undefined,
        [v]
      ),
      f.createToken(ts.SyntaxKind.QuestionToken),
      whenArray(v),
      f.createToken(ts.SyntaxKind.ColonToken),
      otherwise(it)
    );
  };

  /**
   * Steps run whole one after another. More than one is written as consts in
   * an arrow (`const a = map(v, f); return filter(a, g);`), not nested
   * (`filter(map(v, f), g)`): TypeScript infers a nested generic call's
   * input type from the outer call's parameter, which for remeda's steps is
   * its constraint, not the array.
   */
  const wholeSteps = (run: readonly Step[], v: ts.Expression): ts.Expression => {
    if (run.length === 1) return whole(run[0], v);
    const inner: ts.Statement[] = [];
    let current = v;
    run.forEach((step, k) => {
      if (k === run.length - 1) {
        inner.push(f.createReturnStatement(whole(step, current)));
        return;
      }
      const id = name("w");
      inner.push(
        f.createVariableStatement(
          undefined,
          f.createVariableDeclarationList(
            [f.createVariableDeclaration(id, undefined, undefined, whole(step, current))],
            ts.NodeFlags.Const
          )
        )
      );
      current = id;
    });
    return f.createCallExpression(
      f.createParenthesizedExpression(
        f.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
          f.createBlock(inner, true)
        )
      ),
      undefined,
      []
    );
  };

  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    if (!isLazy(s)) {
      value = constant(whole(s, value), "v");
      continue;
    }
    const next = settled[i + 1];
    if (next === undefined || !isLazy(next) || isReducing(s)) {
      // A lone (or reducing) lazy step: run whole on an array, a one-step
      // item-by-item run on any other iterable.
      value = constant(
        byArrayness(
          value,
          (v) => whole(s, v),
          (it) => emitRun(ctx, [s], it, name)
        ),
        "v"
      );
      continue;
    }
    // The run `pipe` would fuse from here: to the first non-lazy step, or
    // through the first reducing one.
    const run: Step[] = [];
    for (let j = i; j < settled.length && isLazy(settled[j]); j++) {
      run.push(settled[j]);
      if (isReducing(settled[j])) break;
    }
    i += run.length - 1;
    if (stoppableFrom(run, 0)) {
      // Fused whatever the input is.
      value = constant(emitRun(ctx, run, value, name), "v");
    } else {
      // On an array `pipe` runs each step whole, one step at a time; on
      // another iterable it fuses the run.
      value = constant(
        byArrayness(
          value,
          (v) => wholeSteps(run, v),
          (it) => emitRun(ctx, run, it, name)
        ),
        "v"
      );
    }
  }

  // A callback's type can name a type declared inside another callback
  // (`map((x) => { class Box {} return new Box(); })`), which the const it
  // is hoisted to can't see. Such a call is left as written.
  if (written.some((t) => !namesResolveAt(ctx, t, call))) {
    return "a callback's type names a type declared inside the call";
  }

  statements.push(f.createReturnStatement(value));
  return f.createCallExpression(
    f.createParenthesizedExpression(
      f.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createBlock(statements, true)
      )
    ),
    undefined,
    []
  );
}

/**
 * `e` with every parameter that has no type annotation given the type the
 * checker gave it in the source (`(u) => u.age` → `(u: User) => u.age`), when
 * `e` is a function literal. The compiled code binds the callback to a const
 * outside the call that contextually typed it, where an unannotated
 * parameter would be an implicit `any` (TS7006). The type is the checker's,
 * written as this file can name it (`typeToPortableTypeNode`); a parameter
 * whose type can't be written, or has no contextual type at all (the source
 * already reports it), stays as it is. The literal itself isn't changed: the
 * result is a new function node around the source's own body.
 */
function withParameterTypes(
  ctx: MacroContext,
  e: ts.Expression,
  written: ts.TypeNode[]
): ts.Expression {
  const fn = skipParens(e);
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return e;
  if (isSyntheticNode(fn) || fn.parameters.every((p) => p.type || isThisParameter(p))) return e;
  const checker = ctx.typeChecker;
  let contextual: ts.Type | undefined;
  try {
    contextual = checker.getContextualType(fn);
  } catch (err) {
    ctx.reportWarning(
      fn,
      `pipe(): could not read this callback's type in the call (${String(err)}); ` +
        `its parameters are written without types`
    );
    return e;
  }
  if (!contextual) return e;
  const f = ts.factory;
  let changed = false;
  const parameters = fn.parameters.map((p) => {
    if (p.type || isSyntheticNode(p) || isThisParameter(p)) return p;
    let type: ts.TypeNode | undefined;
    try {
      type = typeToPortableTypeNode(
        ctx.program,
        checker,
        ctx.sourceFile,
        checker.getTypeAtLocation(p),
        fn
      );
    } catch (err) {
      ctx.reportWarning(
        p,
        `pipe(): could not read this parameter's type (${String(err)}); it is written without one`
      );
      type = undefined;
    }
    if (!type) return p;
    written.push(type);
    changed = true;
    return f.updateParameterDeclaration(
      p,
      p.modifiers,
      p.dotDotDotToken,
      p.name,
      p.questionToken,
      type,
      p.initializer
    );
  });
  if (!changed) return e;
  return ts.isArrowFunction(fn)
    ? f.updateArrowFunction(
        fn,
        fn.modifiers,
        fn.typeParameters,
        parameters,
        fn.type,
        fn.equalsGreaterThanToken,
        fn.body
      )
    : f.updateFunctionExpression(
        fn,
        fn.modifiers,
        fn.asteriskToken,
        fn.name,
        fn.typeParameters,
        parameters,
        fn.type,
        fn.body
      );
}

/** `typeof fn extends (value: infer A, index: infer B, ...rest: any[]) => infer R ? (value: A, index: B) => R : never` */
function firstTwoParameters(fn: string): ts.TypeNode {
  const f = ts.factory;
  const infer = (n: string) =>
    f.createInferTypeNode(f.createTypeParameterDeclaration(undefined, n));
  const param = (n: string, type: ts.TypeNode) =>
    f.createParameterDeclaration(undefined, undefined, n, undefined, type);
  return f.createConditionalTypeNode(
    f.createTypeQueryNode(f.createIdentifier(fn)),
    f.createFunctionTypeNode(
      undefined,
      [
        param("value", infer("A")),
        param("index", infer("B")),
        f.createParameterDeclaration(
          undefined,
          f.createToken(ts.SyntaxKind.DotDotDotToken),
          "rest",
          undefined,
          f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword))
        ),
      ],
      infer("R")
    ),
    f.createFunctionTypeNode(
      undefined,
      [
        param("value", f.createTypeReferenceNode("A")),
        param("index", f.createTypeReferenceNode("B")),
      ],
      f.createTypeReferenceNode("R")
    ),
    f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
  );
}

function stoppableFrom(steps: readonly Step[], from: number): boolean {
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    if (!isLazy(s)) return false;
    if (isStoppable(s)) return true;
    if (isReducing(s)) return false;
  }
  return false;
}

/**
 * One fused run, as remeda's `runFusedSequence` evaluates it:
 *
 *     (() => {
 *       let i0 = 0; const d0 = [];  // per step: index, items so far
 *       let rem1 = n;               // take
 *       let done = false;           // a take reached its count
 *       const out = [];
 *       loop: for (const el of value) {
 *         body: {
 *           d0.push(el); const v0 = f(el, i0++, d0);
 *           if (!(rem1 >= 1)) break loop; rem1 -= 1; if (rem1 < 1) done = true;
 *           out.push(v0);
 *         }
 *         if (done) break;
 *       }
 *       return out;                 // reducing: return out[0]
 *     })()
 */
function emitRun(
  ctx: MacroContext,
  run: readonly Step[],
  source: ts.Expression,
  name: (p: string) => ts.Identifier
): ts.Expression {
  const f = ts.factory;
  const pre: ts.Statement[] = [];
  const declare = (id: ts.Identifier, init: ts.Expression, flags: ts.NodeFlags) =>
    pre.push(
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(id, undefined, undefined, init)],
          flags
        )
      )
    );
  const el = name("el");
  // Labels only where a step breaks to them (an unused label is TS7028
  // under `allowUnusedLabels: false`): the loop for take, the body for
  // filter and find.
  const hasTake = run.some((s) => s.kind === "take");
  const loopLabel = hasTake ? name("loop") : undefined;
  const bodyLabel = run.some((s) => s.kind === "filter" || s.kind === "find")
    ? name("body")
    : undefined;
  const out = name("out");
  const done = hasTake ? name("done") : undefined;
  const body: ts.Statement[] = [];
  let current: ts.Expression = el;

  const callArgs = (fn: Callback, value: ts.Expression): ts.Expression[] => {
    // Pass only what the callback can observe: remeda's index from the second
    // parameter on, the items so far from the third (readCallback has already
    // refused a callback that observes a third argument without getting data,
    // and one that reads `arguments`). A callback with no parameters gets no
    // arguments, which TypeScript would reject (TS2554).
    if (fn.observes === 0) return [];
    const args: ts.Expression[] = [value];
    if (fn.observes < 2) return args;
    const idx = name("i");
    declare(idx, f.createNumericLiteral(0), ts.NodeFlags.Let);
    args.push(f.createPostfixUnaryExpression(idx, ts.SyntaxKind.PlusPlusToken));
    if (fn.observes >= 3) {
      const data = name("data");
      declare(data, f.createArrayLiteralExpression([]), ts.NodeFlags.Const);
      body.push(
        f.createExpressionStatement(
          f.createCallExpression(f.createPropertyAccessExpression(data, "push"), undefined, [value])
        )
      );
      // The items so far, as remeda passes them. The callback's own type for
      // them comes from remeda's types (a non-empty prefix of the input),
      // which an array built here can't be shown to meet: asserted.
      args.push(f.createAsExpression(data, f.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)));
    }
    return args;
  };

  let reducingResult = false;
  for (const s of run) {
    switch (s.kind) {
      case "map": {
        const v = name("v");
        const args = callArgs(s.fn, current);
        body.push(
          f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [
                f.createVariableDeclaration(
                  v,
                  undefined,
                  undefined,
                  f.createCallExpression(s.fn.callee, undefined, args)
                ),
              ],
              ts.NodeFlags.Const
            )
          )
        );
        current = v;
        break;
      }
      case "filter":
      case "find": {
        const args = callArgs(s.fn, current);
        const test = f.createCallExpression(s.fn.callee, undefined, args);
        if (s.kind === "filter") {
          body.push(
            f.createIfStatement(
              f.createPrefixUnaryExpression(
                ts.SyntaxKind.ExclamationToken,
                f.createParenthesizedExpression(test)
              ),
              f.createBreakStatement(bodyLabel!)
            )
          );
        } else {
          // find: the first item that passes is the run's result.
          body.push(
            f.createIfStatement(
              f.createPrefixUnaryExpression(
                ts.SyntaxKind.ExclamationToken,
                f.createParenthesizedExpression(test)
              ),
              f.createBreakStatement(bodyLabel!)
            ),
            f.createReturnStatement(current)
          );
          reducingResult = true;
        }
        break;
      }
      case "first":
        body.push(f.createReturnStatement(current));
        reducingResult = true;
        break;
      case "take": {
        const rem = name("rem");
        declare(rem, s.count, ts.NodeFlags.Let);
        body.push(
          // A count below 1 (or NaN) stops the run when an item reaches it.
          f.createIfStatement(
            f.createPrefixUnaryExpression(
              ts.SyntaxKind.ExclamationToken,
              f.createParenthesizedExpression(
                f.createBinaryExpression(
                  rem,
                  ts.SyntaxKind.GreaterThanEqualsToken,
                  f.createNumericLiteral(1)
                )
              )
            ),
            f.createBreakStatement(loopLabel!)
          ),
          f.createExpressionStatement(
            f.createBinaryExpression(rem, ts.SyntaxKind.MinusEqualsToken, f.createNumericLiteral(1))
          ),
          f.createIfStatement(
            f.createBinaryExpression(rem, ts.SyntaxKind.LessThanToken, f.createNumericLiteral(1)),
            f.createExpressionStatement(
              f.createBinaryExpression(done!, ts.SyntaxKind.EqualsToken, f.createTrue())
            )
          )
        );
        break;
      }
      case "plain":
        throw new Error("emitRun: a non-lazy step in a fused run");
    }
  }

  if (!reducingResult) {
    declare(out, f.createArrayLiteralExpression([]), ts.NodeFlags.Const);
    body.push(
      f.createExpressionStatement(
        f.createCallExpression(f.createPropertyAccessExpression(out, "push"), undefined, [current])
      )
    );
  }
  if (done) declare(done, f.createFalse(), ts.NodeFlags.Let);

  const loopBody: ts.Statement[] = bodyLabel
    ? [f.createLabeledStatement(bodyLabel, f.createBlock(body, true))]
    : [...body];
  if (done) loopBody.push(f.createIfStatement(done, f.createBreakStatement()));
  const forOf = f.createForOfStatement(
    undefined,
    f.createVariableDeclarationList([f.createVariableDeclaration(el)], ts.NodeFlags.Const),
    source,
    f.createBlock(loopBody, true)
  );
  const loop = loopLabel ? f.createLabeledStatement(loopLabel, forOf) : forOf;
  const tail = reducingResult
    ? f.createReturnStatement(f.createVoidZero())
    : f.createReturnStatement(out);
  return f.createCallExpression(
    f.createParenthesizedExpression(
      f.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createBlock([...pre, loop, tail], true)
      )
    ),
    undefined,
    []
  );
}

/** An `await`/`yield` not nested in its own function. */
function findSuspension(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isAwaitExpression(n) || ts.isYieldExpression(n)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}
