/**
 * @typesugar/fusion — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime values, types, and pipeline live in the package's `.` entry.
 * See PEP-050.
 *
 * `lazy(...)` is a plain runtime function: the `LazyPipeline` class handles
 * fusion at runtime (single-pass iteration, no intermediate arrays).
 *
 * `fused(chain)` analyzes a method chain at compile time and emits a single
 * loop directly. Two receiver shapes are fused, each keeping its OWN callback
 * semantics:
 *
 * - **Arrays / tuples** (checked with the type checker): `map`/`filter`
 *   intermediates and `reduce`(with init)/`find`/`some`/`every`/`forEach`
 *   terminals. Callbacks receive `(value, index, array)` exactly as the
 *   Array methods pass them (each stage has its own index counter) and are
 *   called without a `this` receiver.
 * - **`lazy(iterable)` roots**: every intermediate/terminal the fused loop
 *   supports (`map`, `filter`, `take` / `toArray`, `reduce`, `sum`, `count`,
 *   `find`, `some`, `every`, `forEach`, `first`, `last`), with LazyPipeline
 *   semantics (callbacks receive the value only; `find`/`first`/`last` return
 *   `null` when empty).
 *
 * The source and every argument are evaluated once, in source order, before
 * the loop starts.
 *
 * Anything else (another receiver type, an unsupported step, an optional
 * chain, a callback that may read an array the loop never builds, an `await` /
 * `yield` that the loop's arrow would capture) is left unfused: the macro
 * returns the chain expression itself and warns with the reason.
 */

import * as ts from "typescript";
import {
  declaredExportOf,
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  typeToPortableTypeNode,
} from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";
import {
  callArrow,
  contextualSignature,
  declareVariable,
  findSuspension,
  functionLiteral,
  functionOf,
  isThisParameter,
  namesResolveAt,
  readsArguments,
  skipParens,
} from "./callbacks.js";

const MACRO = "fused()";

// ============================================================================
// Chain parsing
// ============================================================================

/** Why a chain is left as written, and the node to report it at. */
class Unfusable {
  constructor(
    readonly at: ts.Node,
    readonly reason: string
  ) {}
}

interface ChainLink {
  readonly name: ts.MemberName;
  readonly args: readonly ts.Expression[];
}

/**
 * `source.a(x).b(y)` as its source and links, innermost first. Stops at a
 * `lazy(...)` root (`F.lazy(xs)` through a namespace import is a call on a
 * property access too).
 */
function parseLinks(
  ctx: MacroContext,
  expr: ts.Expression
): { source: ts.Expression; links: readonly ChainLink[] } | Unfusable {
  const links: ChainLink[] = [];
  let current = skipParens(expr);
  while (ts.isCallExpression(current) && !isLazyRoot(ctx, current)) {
    const callee = current.expression;
    if (!ts.isPropertyAccessExpression(callee)) break;
    // `a?.b(f).c(g)` is `undefined` as a whole when `a` is, whatever type the
    // checker gives `a`.
    if (ts.isOptionalChain(current) || ts.isOptionalChain(callee)) {
      return new Unfusable(callee.name, "the chain uses `?.`, which can end it early");
    }
    if (current.arguments.some(ts.isSpreadElement)) {
      return new Unfusable(callee.name, `\`.${callee.name.text}()\` is called with a spread`);
    }
    links.unshift({ name: callee.name, args: current.arguments });
    current = callee.expression;
  }
  if (links.length === 0) {
    return new Unfusable(
      expr,
      "the argument isn't a chain of method calls ending in one that gives a result, such as `.reduce()`"
    );
  }
  return { source: current, links };
}

type Mode = "array" | "lazy";

type IntermediateStep =
  | { readonly type: "map" | "filter"; readonly fn: ts.Expression; readonly at: ts.Node }
  | { readonly type: "take"; readonly count: ts.Expression };

type TerminalStep =
  | {
      readonly type: "reduce";
      readonly fn: ts.Expression;
      readonly init: ts.Expression;
      readonly at: ts.Node;
    }
  | {
      readonly type: "find" | "some" | "every" | "forEach";
      readonly fn: ts.Expression;
      readonly at: ts.Node;
    }
  | { readonly type: "toArray" | "sum" | "count" | "first" | "last" };

/** Read the links as steps of the receiver's kind. */
function readSteps(
  mode: Mode,
  links: readonly ChainLink[]
): { intermediates: readonly IntermediateStep[]; terminal: TerminalStep } | Unfusable {
  const intermediates: IntermediateStep[] = [];
  for (const { name, args } of links.slice(0, -1)) {
    const type = name.text;
    if (type !== "map" && type !== "filter" && !(type === "take" && mode === "lazy")) {
      return new Unfusable(name, `the loop can't run \`.${type}()\``);
    }
    if (args.length !== 1) return new Unfusable(name, wrongArguments(type, args));
    intermediates.push(
      type === "take" ? { type, count: args[0] } : { type, fn: args[0], at: name }
    );
  }
  const { name, args } = links[links.length - 1];
  const type = name.text;
  switch (type) {
    case "reduce":
      if (args.length !== 2) {
        return new Unfusable(
          name,
          args.length === 1 ? "`.reduce()` has no initial value" : wrongArguments(type, args)
        );
      }
      return {
        intermediates,
        terminal: { type, fn: args[0], init: args[1], at: name },
      };
    case "find":
    case "some":
    case "every":
    case "forEach":
      if (args.length !== 1) return new Unfusable(name, wrongArguments(type, args));
      return { intermediates, terminal: { type, fn: args[0], at: name } };
    case "toArray":
    case "sum":
    case "count":
    case "first":
    case "last":
      if (mode === "array") break;
      if (args.length !== 0) return new Unfusable(name, wrongArguments(type, args));
      return { intermediates, terminal: { type } };
  }
  return new Unfusable(name, `the loop can't end a chain with \`.${type}()\``);
}

function wrongArguments(method: string, args: readonly ts.Expression[]): string {
  return args.length === 2 && method !== "reduce" && method !== "take"
    ? `\`.${method}()\` is given a \`this\` value for its callback`
    : `\`.${method}()\` has ${args.length} arguments`;
}

// ============================================================================
// The receiver
// ============================================================================

/**
 * Is `call` a `lazy(iterable)` root? The callee must BE @typesugar/fusion's
 * `lazy`, resolved through the checker (imports, renames, namespaces), not a
 * function that happens to be spelled `lazy`.
 */
function isLazyRoot(ctx: MacroContext, call: ts.CallExpression): boolean {
  if (call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0])) return false;
  const callee = declaredExportOf(ctx.typeChecker, call.expression);
  return callee?.module === "@typesugar/fusion" && callee.name === "lazy";
}

function classifyReceiver(
  ctx: MacroContext,
  source: ts.Expression
): { mode: Mode; iterable: ts.Expression } | Unfusable {
  const src = skipParens(source);
  if (isSyntheticNode(src)) {
    return new Unfusable(source, "the receiver is macro-generated, so its type cannot be checked");
  }
  if (ts.isCallExpression(src) && isLazyRoot(ctx, src)) {
    return { mode: "lazy", iterable: src.arguments[0] };
  }
  const checker = ctx.typeChecker;
  try {
    const type = checker.getTypeAtLocation(src);
    if (
      checker.getNonNullableType(type) === type &&
      (checker.isArrayType(type) || checker.isTupleType(type))
    ) {
      return { mode: "array", iterable: source };
    }
    return new Unfusable(
      source,
      `the chain must start from an array, a tuple or a \`lazy(...)\` call written in it, ` +
        `not a value of type \`${checker.typeToString(type)}\``
    );
  } catch (e) {
    return new Unfusable(source, `type-checking the receiver failed (${String(e)})`);
  }
}

// ============================================================================
// Callbacks
// ============================================================================

/** What the function a callback names says about the arguments it gets. */
interface CallbackFacts {
  /**
   * How many arguments it can read, or undefined when nothing here says (its
   * type doesn't: `const f: (s: string) => number = parseInt` reads two).
   */
  readonly reads: number | undefined;
  readonly declaresThis: boolean;
}

function callbackFacts(ctx: MacroContext, e: ts.Expression): CallbackFacts {
  const fn = functionOf(MACRO, ctx, e, { imported: true });
  if (!fn) return { reads: builtInArguments(ctx, e), declaresThis: false };
  return {
    reads: !ts.isArrowFunction(fn) && readsArguments(fn) ? Infinity : countParameters(fn),
    declaresThis: fn.parameters.some(isThisParameter),
  };
}

function countParameters(fn: ts.SignatureDeclaration): number {
  // A `this` parameter takes no argument.
  const params = fn.parameters.filter((p) => !isThisParameter(p));
  return params.some((p) => p.dotDotDotToken) ? Infinity : params.length;
}

/**
 * How many arguments a function of the standard library reads, when `e` names
 * one directly (`String`, `Math.max`): TypeScript's own declarations list
 * every parameter.
 */
function builtInArguments(ctx: MacroContext, e: ts.Expression): number | undefined {
  const callee = skipParens(e);
  const root = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
  if (!ts.isIdentifier(root) || isSyntheticNode(callee)) return undefined;
  const checker = ctx.typeChecker;
  const isBuiltIn = (d: ts.Node) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile());
  try {
    // The value's declaration: other packages add to the interface of the same
    // name (`@types/node` does to `String`).
    const global = checker.getSymbolAtLocation(root)?.valueDeclaration;
    if (!global || !isBuiltIn(global)) return undefined;
    let most: number | undefined;
    for (const signature of checker.getTypeAtLocation(callee).getCallSignatures()) {
      const declaration = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
      if (!declaration || !isBuiltIn(declaration)) return undefined;
      most = Math.max(most ?? 0, countParameters(declaration));
    }
    return most;
  } catch (err) {
    ctx.reportWarning(
      callee,
      `${MACRO}: could not read this callback's signatures (${String(err)}); ` +
        `it is treated as a function that may read any argument`
    );
    return undefined;
  }
}

// ============================================================================
// Code generation
// ============================================================================

interface Plan {
  /** The whole chain, as written. */
  readonly chain: ts.Expression;
  readonly mode: Mode;
  readonly iterable: ts.Expression;
  readonly intermediates: readonly IntermediateStep[];
  readonly terminal: TerminalStep;
}

/**
 * The loop for a plan. For `arr.map((x, i) => x * i).filter((x) => x > 5).reduce((a, b) => a + b, 0)`:
 *
 *     (() => {
 *       const src = arr;
 *       const fn1: (value: number, index: number) => number = (x, i) => x * i;
 *       const fn2: (value: number) => unknown = (x) => x > 5;
 *       const fn3: (previousValue: number, currentValue: number) => number = (a, b) => a + b;
 *       let acc: number = 0;
 *       let i = 0;
 *       for (const el of src) {
 *         const v = fn1(el, i++);
 *         if (!(fn2(v))) continue;
 *         acc = fn3(acc, v);
 *       }
 *       return acc;
 *     })()
 *
 * The callbacks are consts so that each is created once, as the chain creates
 * it: one created in the loop is a new function per element, so a function
 * that keeps state on itself would lose it.
 */
function emitFusedLoop(ctx: MacroContext, plan: Plan): ts.Expression | Unfusable {
  const f = ts.factory;
  const { mode, intermediates, terminal } = plan;
  // Inside a hygiene scope one prefix maps to one name, so each name in this
  // expansion gets its own suffix.
  let nameIdx = 0;
  const name = (p: string) => ctx.generateUniqueName(`fusion_${p}${nameIdx++}`);

  // What the chain evaluates before it runs, in source order; then the loop's
  // own state.
  const evaluated: ts.Statement[] = [];
  const state: ts.Statement[] = [];
  const { Const, Let } = ts.NodeFlags;

  /** `type`, unless it names something out of scope where the loop goes. */
  const inScope = <T extends ts.TypeNode>(type: T | undefined): T | undefined =>
    type && namesResolveAt(MACRO, ctx, type, plan.chain) ? type : undefined;

  // The chain's own type, for the variable that becomes the result: its
  // initial value (`[]`, `null`, a `reduce` start) may have a narrower one.
  const resultType = () => inScope(typeNodeOf(ctx, plan.chain));

  const src = name("src");
  evaluated.push(declareVariable(src, plan.iterable, Const, inScope(sourceType(ctx, plan))));

  /**
   * Bind a callback, and give the call the loop makes to it. `stage` counts
   * the steps before it; `leading` is the argument before the value, with its
   * type.
   */
  const bindCallback = (
    step: { readonly fn: ts.Expression; readonly at: ts.Node; readonly type: string },
    stage: number,
    value: ts.Expression,
    leading?: { readonly arg: ts.Expression; readonly type: ts.TypeNode | undefined }
  ): ts.Expression | Unfusable => {
    const { reads, declaresThis } = callbackFacts(ctx, step.fn);
    // An array method passes the index and the array after the value.
    const before = leading ? 1 : 0;
    const passed = before + (mode === "array" ? 3 : 1);
    const count = Math.min(reads ?? Infinity, passed);
    if (mode === "array" && count === passed && stage > 0) {
      return new Unfusable(
        step.at,
        reads === undefined
          ? `the callback of \`.${step.type}()\` isn't a function this file can read, so it may read ` +
              `the array passed to it, which the loop never builds (an arrow, \`(x) => f(x)\`, can't)`
          : `the callback of \`.${step.type}()\` can read the array passed to it, which the loop never builds`
      );
    }

    const args = [...(leading ? [leading.arg] : []), value];
    if (count > before + 1) {
      const index = name("i");
      state.push(declareVariable(index, f.createNumericLiteral(0), Let));
      args.push(f.createPostfixUnaryExpression(index, ts.SyntaxKind.PlusPlusToken), src);
    }
    args.length = count;

    // Declared with the type the step gives it, cut to the arguments passed,
    // so its parameters keep their types and it is still checked.
    const type = inScope(contextualSignature(MACRO, ctx, step.fn)?.(count));
    const literal = functionLiteral(step.fn);
    let callee: ts.Expression;
    if (!type && literal && !literal.name && !declaresThis) {
      // Its type can't be written here, but called in place it needs none. One
      // with a name can refer to itself, so it has to be one function.
      callee = f.createParenthesizedExpression(literal);
      // Its parameters take their types from the arguments, and a variable's
      // may be narrowed to what it holds so far.
      if (leading?.type && count > 0) args[0] = f.createAsExpression(leading.arg, leading.type);
    } else if (!type && (literal || declaresThis || reads === undefined)) {
      return new Unfusable(
        step.at,
        `the callback of \`.${step.type}()\` has a type that can't be written outside the chain`
      );
    } else {
      callee = name("fn");
      evaluated.push(declareVariable(callee as ts.Identifier, step.fn, Const, type));
    }
    return f.createCallExpression(callee, undefined, args);
  };

  const el = name("el");
  const hasTake = intermediates.some((s) => s.type === "take");
  // A label only when a filter breaks to it (an unused label is TS7028
  // under `allowUnusedLabels: false`).
  const bodyLabel =
    hasTake && intermediates.some((s) => s.type === "filter") ? name("body") : undefined;
  // `continue` skips the rest of this element; with a take present we break
  // out of the labeled body instead so the post-element take check still runs.
  const skipElement = (): ts.Statement =>
    bodyLabel ? f.createBreakStatement(bodyLabel) : f.createContinueStatement();
  const not = (e: ts.Expression) =>
    f.createPrefixUnaryExpression(
      ts.SyntaxKind.ExclamationToken,
      f.createParenthesizedExpression(e)
    );
  const assign = (id: ts.Identifier, e: ts.Expression) =>
    f.createExpressionStatement(f.createAssignment(id, e));

  const remaining: ts.Identifier[] = [];
  const body: ts.Statement[] = [];
  let value: ts.Expression = el;

  for (const [stage, step] of intermediates.entries()) {
    if (step.type === "take") {
      // Counts down from the count as written: `!(left >= 1)` stops where
      // LazyPipeline's truncated count does, for fractions, negatives and NaN.
      const left = name("take");
      evaluated.push(
        declareVariable(left, step.count, Let, f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword))
      );
      remaining.push(left);
      body.push(
        f.createExpressionStatement(
          f.createPostfixUnaryExpression(left, ts.SyntaxKind.MinusMinusToken)
        )
      );
      continue;
    }
    const call = bindCallback(step, stage, value);
    if (call instanceof Unfusable) return call;
    if (step.type === "map") {
      const mapped = name("v");
      body.push(declareVariable(mapped, call, Const));
      value = mapped;
    } else {
      body.push(f.createIfStatement(not(call), skipElement()));
    }
  }

  const stage = intermediates.length;
  let result: ts.Expression | undefined;
  switch (terminal.type) {
    case "reduce": {
      const acc = name("acc");
      const type = resultType();
      const call = bindCallback(terminal, stage, value, { arg: acc, type });
      if (call instanceof Unfusable) return call;
      evaluated.push(declareVariable(acc, terminal.init, Let, type));
      body.push(assign(acc, call));
      result = acc;
      break;
    }
    case "toArray": {
      const items = name("items");
      state.push(declareVariable(items, f.createArrayLiteralExpression([]), Const, resultType()));
      body.push(
        f.createExpressionStatement(
          f.createCallExpression(f.createPropertyAccessExpression(items, "push"), undefined, [
            value,
          ])
        )
      );
      result = items;
      break;
    }
    case "sum":
    case "count": {
      const total = name(terminal.type);
      state.push(declareVariable(total, f.createNumericLiteral(0), Let));
      body.push(
        f.createExpressionStatement(
          terminal.type === "sum"
            ? f.createBinaryExpression(total, ts.SyntaxKind.PlusEqualsToken, value)
            : f.createPostfixUnaryExpression(total, ts.SyntaxKind.PlusPlusToken)
        )
      );
      result = total;
      break;
    }
    case "find":
    case "some":
    case "every":
    case "forEach": {
      const call = bindCallback(terminal, stage, value);
      if (call instanceof Unfusable) return call;
      if (terminal.type === "forEach") {
        body.push(f.createExpressionStatement(call));
      } else if (terminal.type === "find") {
        body.push(f.createIfStatement(call, f.createReturnStatement(value)));
        result = mode === "array" ? f.createVoidZero() : f.createNull();
      } else if (terminal.type === "some") {
        body.push(f.createIfStatement(call, f.createReturnStatement(f.createTrue())));
        result = f.createFalse();
      } else {
        body.push(f.createIfStatement(not(call), f.createReturnStatement(f.createFalse())));
        result = f.createTrue();
      }
      break;
    }
    case "first":
      body.push(f.createReturnStatement(value));
      result = f.createNull();
      break;
    case "last": {
      const last = name("last");
      state.push(declareVariable(last, f.createNull(), Let, resultType()));
      body.push(assign(last, value));
      result = last;
      break;
    }
  }

  const loopOver = (statements: readonly ts.Statement[]): ts.Statement =>
    f.createForOfStatement(
      undefined,
      f.createVariableDeclarationList([f.createVariableDeclaration(el)], Const),
      src,
      f.createBlock(statements, true)
    );
  let loop: ts.Statement;
  if (hasTake) {
    // Checked before the loop and after each element, so a chain that has all
    // it takes never asks the source for another.
    const wantsMore = () =>
      remaining
        .map(
          (left): ts.Expression =>
            f.createBinaryExpression(
              left,
              ts.SyntaxKind.GreaterThanEqualsToken,
              f.createNumericLiteral(1)
            )
        )
        .reduce((a, b) => f.createLogicalAnd(a, b));
    loop = f.createIfStatement(
      wantsMore(),
      loopOver([
        ...(bodyLabel ? [f.createLabeledStatement(bodyLabel, f.createBlock(body, true))] : body),
        f.createIfStatement(not(wantsMore()), f.createBreakStatement()),
      ])
    );
  } else {
    loop = loopOver(body);
  }

  return callArrow([
    ...evaluated,
    ...state,
    loop,
    ...(result ? [f.createReturnStatement(result)] : []),
  ]);
}

/**
 * The type to declare the source with, where the expression needs one: `[]`
 * alone is an implicit `any[]`, and the argument of `lazy` may get its type
 * from the call (`lazy<number>(new Set())`). A name or a member keeps its own.
 */
function sourceType(ctx: MacroContext, { mode, iterable }: Plan): ts.TypeNode | undefined {
  const source = skipParens(iterable);
  if (ts.isArrayLiteralExpression(source)) return typeNodeOf(ctx, iterable);
  if (
    mode === "array" ||
    ts.isIdentifier(source) ||
    ts.isPropertyAccessExpression(source) ||
    ts.isElementAccessExpression(source)
  ) {
    return undefined;
  }
  return typeNodeOf(ctx, iterable, (e) => ctx.typeChecker.getContextualType(e));
}

/**
 * The type the checker gave `expr` in the source (or the one `read` gives), as
 * a type node this file can name.
 */
function typeNodeOf(
  ctx: MacroContext,
  expr: ts.Expression,
  read = (e: ts.Expression): ts.Type | undefined => ctx.typeChecker.getTypeAtLocation(e)
): ts.TypeNode | undefined {
  if (isSyntheticNode(expr)) return undefined;
  try {
    const type = read(expr);
    if (!type) return undefined;
    return typeToPortableTypeNode(ctx.program, ctx.typeChecker, ctx.sourceFile, type, expr);
  } catch (err) {
    ctx.reportWarning(
      expr,
      `${MACRO}: could not read this expression's type (${String(err)}); ` +
        `the loop declares it without one`
    );
    return undefined;
  }
}

// ============================================================================
// Macro definitions
// ============================================================================

/** The loop for `chain`, or why there is none. */
function fuse(ctx: MacroContext, chain: ts.Expression): ts.Expression | Unfusable {
  const parsed = parseLinks(ctx, chain);
  if (parsed instanceof Unfusable) return parsed;

  // The loop runs inside a plain arrow. An await/yield in the source, a
  // callback expression, a take count or the reduce init would be moved into
  // it and become a SyntaxError.
  const suspension = findSuspension(chain);
  if (suspension) {
    return new Unfusable(
      suspension,
      `the chain contains '${ts.isAwaitExpression(suspension) ? "await" : "yield"}' ` +
        `outside a callback, which cannot be moved into the loop`
    );
  }

  const receiver = classifyReceiver(ctx, parsed.source);
  if (receiver instanceof Unfusable) return receiver;
  const steps = readSteps(receiver.mode, parsed.links);
  if (steps instanceof Unfusable) return steps;
  return emitFusedLoop(ctx, { chain, ...receiver, ...steps });
}

/**
 * @deprecated Generated names now come from `ctx.generateUniqueName`, which is
 * per-file and reproducible, so there is no module-global counter to reset.
 */
export function resetFusionCounter(): void {}

/**
 * The `lazy` expression macro.
 *
 * Kept for API compatibility but NOT registered: it was a pass-through, and
 * registering an identity macro made the transformer drop the user's
 * `import { lazy }` (it removes imports that resolve to macros), so every
 * `lazy(...)` call outside `fused()` became a ReferenceError at runtime.
 * `lazy` is an ordinary runtime function.
 */
export const lazyMacro = defineExpressionMacro({
  name: "lazy",
  module: "@typesugar/fusion",
  description: "Create a lazy, fused iterator pipeline",
  expand(_ctx, callExpr, _args) {
    return callExpr;
  },
});

/**
 * The `fused` expression macro — compile-time loop fusion.
 *
 * @example
 * ```typescript
 * fused(arr.map((x) => x * 2).filter((x) => x > 5).reduce((a, b) => a + b, 0));
 * ```
 *
 * becomes a loop over `arr` that builds no intermediate array (its shape is at
 * `emitFusedLoop`). A chain that cannot be fused without changing its meaning
 * is returned unchanged, as the runtime `fused(x) => x` does, with a warning
 * that says why.
 */
export const fusedMacro = defineExpressionMacro({
  name: "fused",
  module: "@typesugar/fusion",
  description: "Fuse element-wise array/vector operations into a single loop",
  expand(ctx: MacroContext, callExpr: ts.CallExpression, args: readonly ts.Expression[]) {
    // fused() with no / extra arguments: leave the call to the runtime identity.
    if (args.length !== 1) return callExpr;
    const loop = fuse(ctx, args[0]);
    if (loop instanceof Unfusable) {
      ctx.reportWarning(loop.at, `${MACRO}: ${loop.reason}; left unfused`);
      return args[0];
    }
    return loop;
  },
});

/** Register fusion macros with the global registry. Called on package import. */
export function register(): void {
  globalRegistry.register(fusedMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();

// A library's own `pipe`, compiled into one loop.
export { defineLazyPipe } from "./lazy-pipe.js";
export type { LazyPipeDeclaration, LazyStepKind, LazyPipeSemantics } from "./lazy-pipe.js";
