/**
 * Testing Macros - Compile-time testing superpowers for TypeScript
 *
 * Inspired by:
 * - Rust: assert_eq!, #[test], proptest!, insta::assert_snapshot!
 * - Elixir: ExUnit's power assertions, doctest
 * - Swift: #expect macro with sub-expression capture
 * - Nim: check() with expression decomposition
 * - Scala 3: derives for Arbitrary, inline assertions
 *
 * Provides:
 * - assert()          — Expression macro: captures every sub-expression on failure
 * - @derive(Arbitrary) — Derive macro: generates random value generators from types
 * - staticAssert()    — Expression macro: fail the BUILD if invariant is violated
 * - testCases()       — Attribute and expression macro: expand one test into N parameterized tests
 * - assertSnapshot()  — Expression macro: snapshot testing with source capture
 * - typeAssert<T>()   — Expression macro: compile-time type relationship checks
 */

import * as ts from "typescript";
import {
  booleanLiteralValue,
  defineExpressionMacro,
  defineAttributeMacro,
  globalRegistry,
  hasSourceText,
  isSyntheticNode,
  isStrayDecoratorCall,
  ownTestFunctionInScope,
  writtenFormOf,
  type MacroContext,
  type AttributeTarget,
} from "@typesugar/core";

import { constStatement, dataToExpression, iife, propertyName, runtimeRef } from "./codegen.js";
import { ArbitraryDerive } from "./arbitrary.js";
import { reportMockDecorator, reportTestCasesDecorator } from "./retired.js";

export { ArbitraryDerive };

// Re-export test utilities from macro-context
export { createMacroTestContext, parseSource, type TestMacroContext } from "./macro-context.js";

/** Whether `node` contains a node matching `test` that belongs to ITS function (not a nested one). */
function containsOwn(node: ts.Node, test: (n: ts.Node) => boolean): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (test(n)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

// ============================================================================
// powerAssert() — Power Assertions with Sub-Expression Capture
// ============================================================================

function isSelfExplanatoryLiteral(n: ts.Expression): boolean {
  return (
    ts.isNumericLiteral(n) ||
    ts.isStringLiteral(n) ||
    ts.isNoSubstitutionTemplateLiteral(n) ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword
  );
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** Whether the right operand may not run. */
function isShortCircuitOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

/**
 * Rebuild `expr` so every meaningful sub-expression records its value into
 * `values[i]` AS IT IS EVALUATED — `(values[i] = <sub>)` — so on failure the
 * diagram shows the values from the one real evaluation. Nothing is evaluated
 * twice (side effects such as `n++` happen once), and sub-expressions that
 * short-circuiting skipped are simply absent from `values`.
 *
 * Positions that must stay un-wrapped for the program to mean the same thing
 * are left alone: assignment / `++`/`--` targets, method-call callees (wrapping
 * would lose `this`, also through parentheses and `!`), the inner links of an
 * optional chain (wrapping would end the chain early), `super`, `import(...)`,
 * and the `#x` of `#x in obj`, which is not an expression.
 */
function instrumentAssertion(
  factory: ts.NodeFactory,
  expr: ts.Expression,
  source: ts.Expression,
  sourceFile: ts.SourceFile,
  values: ts.Identifier
): { instrumented: ts.Expression; positions: number[] } {
  const exprStart = source.getStart(sourceFile);
  const exprEnd = source.getEnd();
  const positions: number[] = [];

  // `expr` has already been macro-expanded (assert is `expandArgumentsFirst`).
  // A node a nested macro generated is synthetic: it has no column of its
  // own. If it is a COPY of a source node (an expansion that reuses an
  // operand clones it, keeping an `original` link: the operands of a
  // rewritten `a === b`, the receiver of a rewritten `n.show()`), it is drawn
  // at that source node's column; anything else synthetic is not recorded,
  // but its children are still visited by the same rules. A source node from
  // outside the assertion (reused by an expansion) has no column in this
  // diagram either.
  //
  // The original is preferred even when `n` has a position: a node rebuilt
  // around an expanded child (`xs.uniq()[0]`) keeps its position, but the child
  // has none. Every child of the original has one.
  //
  // An erased expression (`b.value`, which is `b` at run time) is drawn where
  // the source has it.
  const sourceOf = (n: ts.Node): ts.Node | undefined => {
    const written = ts.isPartiallyEmittedExpression(n) ? writtenFormOf(n) : undefined;
    if (written) return sourceOf(written);
    const original = ts.getOriginalNode(n);
    if (!isSyntheticNode(original)) return original;
    return isSyntheticNode(n) ? undefined : n;
  };

  // An expansion can read one source operand several times. All its reads share
  // one slot. A read is recorded unless an earlier one always runs before it:
  // in `c === p || (c != null && ...)` only the first `c` is, while in
  // `s ? f(c) : g(c)` both are, because either may be the one that runs.
  const slots = new Map<ts.Node, number>();
  let alreadyRead = new Set<ts.Node>();
  const visitMaybeSkipped = (n: ts.Expression): ts.Expression => {
    const before = new Set(alreadyRead);
    const visited = visit(n, true);
    alreadyRead = before;
    return visited;
  };
  const hasColumn = (n: ts.Expression): boolean => {
    const src = sourceOf(n);
    return (
      !!src &&
      !alreadyRead.has(src) &&
      // The factory adds parentheses where precedence needs them, and gives
      // them the position of what they wrap.
      !(ts.isParenthesizedExpression(src) && !hasSourceText(src)) &&
      src.getStart(sourceFile) >= exprStart &&
      src.getEnd() <= exprEnd
    );
  };

  // Offset in the assertion's source where this sub-expression's value
  // appears in the diagram: at the property name for property access and
  // method calls, the bracket for element access, the operator for binary
  // and conditional expressions, otherwise the start. Read from the source
  // node (see sourceOf).
  const displayOffset = (n: ts.Expression): number => {
    const src = sourceOf(n) ?? n;
    // A child can still lack a position when `src` was given its own by hand.
    const offset = (part: ts.Node, at: "start" | "end" = "start"): number => {
      const from = isSyntheticNode(part) ? src : part;
      return (
        (from === part && at === "end" ? from.getEnd() : from.getStart(sourceFile)) - exprStart
      );
    };
    let access: ts.Node = src;
    if (ts.isCallExpression(src)) {
      access = src.expression;
      while (ts.isParenthesizedExpression(access) || ts.isNonNullExpression(access)) {
        access = access.expression;
      }
    }
    if (ts.isPropertyAccessExpression(access)) return offset(access.name);
    if (ts.isElementAccessExpression(access)) return offset(access.expression, "end");
    if (ts.isBinaryExpression(src)) return offset(src.operatorToken);
    if (ts.isConditionalExpression(src)) return offset(src.questionToken);
    return offset(src);
  };

  // An erased read is the link it was written as.
  const inChain = (n: ts.Expression): boolean => {
    const written = ts.isPartiallyEmittedExpression(n) ? writtenFormOf(n) : undefined;
    return ((written ?? n).flags & ts.NodeFlags.OptionalChain) !== 0;
  };

  // Under `!`, only plain reads and calls are recorded. A literal, function or
  // `&&` there needs the contextual type or narrowing that recording removes.
  let nonNullDepth = 0;
  const isRead = (e: ts.Expression): boolean =>
    ts.isParenthesizedExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isPartiallyEmittedExpression(e)
      ? isRead(e.expression)
      : ts.isIdentifier(e) ||
        ts.isPropertyAccessExpression(e) ||
        ts.isElementAccessExpression(e) ||
        ts.isCallExpression(e);

  const visit = (n: ts.Expression, wantRecord: boolean): ts.Expression => {
    if (
      isSelfExplanatoryLiteral(n) ||
      n.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isPrivateIdentifier(n) ||
      (nonNullDepth > 0 && !isRead(n))
    ) {
      return n;
    }
    if (ts.isNonNullExpression(n) && isRead(n.expression)) {
      nonNullDepth++;
      const operand = visit(n.expression, wantRecord);
      nonNullDepth--;
      return factory.updateNonNullExpression(n, operand);
    }
    const record = wantRecord && hasColumn(n);

    // Allocate the index before visiting children: pre-order, matching the
    // left-to-right reading order of the diagram.
    let index = -1;
    if (record) {
      const src = sourceOf(n)!;
      alreadyRead.add(src);
      index = slots.get(src) ?? positions.length;
      if (index === positions.length) {
        slots.set(src, index);
        positions.push(displayOffset(n));
      }
    }

    let rebuilt: ts.Expression = n;
    if (ts.isPartiallyEmittedExpression(n)) {
      const chainLink = inChain(n) && inChain(n.expression);
      rebuilt = factory.updatePartiallyEmittedExpression(n, visit(n.expression, !chainLink));
    } else if (ts.isBinaryExpression(n)) {
      const left = isAssignmentOperator(n.operatorToken.kind) ? n.left : visit(n.left, true);
      const right = isShortCircuitOperator(n.operatorToken.kind)
        ? visitMaybeSkipped(n.right)
        : visit(n.right, true);
      rebuilt = factory.updateBinaryExpression(n, left, n.operatorToken, right);
    } else if (ts.isPropertyAccessExpression(n)) {
      const chainLink = inChain(n) && inChain(n.expression);
      rebuilt = factory.updatePropertyAccessExpression(n, visit(n.expression, !chainLink), n.name);
    } else if (ts.isElementAccessExpression(n)) {
      const chainLink = inChain(n) && inChain(n.expression);
      rebuilt = factory.updateElementAccessExpression(
        n,
        visit(n.expression, !chainLink),
        visit(n.argumentExpression, true)
      );
    } else if (ts.isCallExpression(n)) {
      const callee = n.expression;
      // The callee is never recorded: a function's value says nothing in the
      // diagram, and wrapping a method reference would lose its `this`.
      const newCallee = callee.kind === ts.SyntaxKind.ImportKeyword ? callee : visit(callee, false);
      const newArgs = n.arguments.map((arg) =>
        ts.isSpreadElement(arg)
          ? factory.updateSpreadElement(arg, visit(arg.expression, true))
          : visit(arg, true)
      );
      rebuilt = factory.updateCallExpression(n, newCallee, n.typeArguments, newArgs);
    } else if (ts.isPrefixUnaryExpression(n)) {
      const mutates =
        n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken;
      if (!mutates) {
        rebuilt = factory.updatePrefixUnaryExpression(n, visit(n.operand, true));
      }
    } else if (ts.isParenthesizedExpression(n)) {
      rebuilt = factory.updateParenthesizedExpression(n, visit(n.expression, wantRecord));
    } else if (ts.isConditionalExpression(n)) {
      rebuilt = factory.updateConditionalExpression(
        n,
        visit(n.condition, true),
        n.questionToken,
        visitMaybeSkipped(n.whenTrue),
        n.colonToken,
        visitMaybeSkipped(n.whenFalse)
      );
    }

    if (index < 0) return rebuilt;
    return factory.createParenthesizedExpression(
      factory.createAssignment(
        factory.createElementAccessExpression(values, factory.createNumericLiteral(index)),
        rebuilt
      )
    );
  };

  return { instrumented: visit(expr, true), positions };
}

export const assertMacro = defineExpressionMacro({
  name: "assert",
  module: "@typesugar/testing",
  description:
    "Assert with sub-expression capture — on failure, shows the value of every sub-expression",
  // Instrumenting first wrapped `summon` in `summon<Show<number>>()` as
  // `(values[i] = summon)()` (so it never expanded and threw at run time) and
  // hid extension-method receivers from the checker: expand the argument's
  // macros first, then instrument what they produced.
  expandArgumentsFirst: true,

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length < 1 || args.length > 2) {
      ctx.reportError(
        callExpr,
        "assert expects 1 or 2 arguments: assert(expr) or assert(expr, message)"
      );
      return callExpr;
    }

    // `args` are already macro-expanded; `callExpr.arguments` is the source.
    const expr = args[0];
    const source = callExpr.arguments[0] ?? expr;
    const customMessage = args.length === 2 ? args[1] : undefined;
    const factory = ctx.factory;
    const sourceFile = ctx.sourceFile;
    const fail = runtimeRef(ctx, "__powerAssertFail");
    // Everything else on the line of the failing call is generated, so without
    // this the source map has nothing for it and a test runner reports the
    // failure at the line number of the expanded code.
    if (!isSyntheticNode(callExpr)) {
      ts.setSourceMapRange(fail, { pos: callExpr.getStart(sourceFile), end: callExpr.getEnd() });
    }
    const values = ctx.generateUniqueName("pa_vals");

    // Generates:
    //
    //   (() => {
    //     const <values>: any[] = [];
    //     if (!(<expr, each sub-expression wrapped as (<values>[i] = sub)>))
    //       __powerAssertFail("<expr source>", [<display columns>], <values>, <message>);
    //   })()
    //
    // (async + awaited when the expression awaits). The expression is
    // evaluated exactly once; the diagram is built by the runtime helper.
    let instrumented: ts.Expression;
    let positions: number[];
    let exprSource: string;
    if (isSyntheticNode(source)) {
      // A macro-generated argument has no source text or positions to draw a
      // diagram from: assert it plainly (still evaluated once).
      ctx.reportWarning(
        callExpr,
        "assert(): argument is macro-generated, so the failure message will not include a sub-expression diagram"
      );
      instrumented = expr;
      positions = [];
      exprSource = ts
        .createPrinter({ removeComments: true })
        .printNode(ts.EmitHint.Expression, expr, sourceFile);
    } else {
      ({ instrumented, positions } = instrumentAssertion(
        factory,
        expr,
        source,
        sourceFile,
        values
      ));
      exprSource = source.getText(sourceFile);
    }

    const isYield = (n: ts.Node) => ts.isYieldExpression(n);
    if (containsOwn(expr, isYield) || (customMessage && containsOwn(customMessage, isYield))) {
      // A `yield` can't move into the function the instrumented form needs:
      // `<expr> || __powerAssertFail("<expr source>", [], [], <message>)`.
      ctx.reportWarning(
        callExpr,
        "assert(): the argument contains `yield`, so the failure message will not include a sub-expression diagram"
      );
      const plain = [
        factory.createStringLiteral(exprSource),
        factory.createArrayLiteralExpression([]),
        factory.createArrayLiteralExpression([]),
        ...(customMessage ? [customMessage] : []),
      ];
      return factory.createLogicalOr(expr, factory.createCallExpression(fail, undefined, plain));
    }

    const isAwait = (n: ts.Node) => ts.isAwaitExpression(n);
    const failArgs: ts.Expression[] = [
      factory.createStringLiteral(exprSource),
      factory.createArrayLiteralExpression(positions.map((p) => factory.createNumericLiteral(p))),
      values,
    ];
    if (customMessage) failArgs.push(customMessage);

    return iife(
      factory,
      [
        constStatement(
          factory,
          values,
          factory.createArrayLiteralExpression([]),
          factory.createArrayTypeNode(factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword))
        ),
        factory.createIfStatement(
          factory.createPrefixUnaryExpression(
            ts.SyntaxKind.ExclamationToken,
            factory.createParenthesizedExpression(instrumented)
          ),
          factory.createExpressionStatement(factory.createCallExpression(fail, undefined, failArgs))
        ),
      ],
      containsOwn(expr, isAwait) ||
        (customMessage !== undefined && containsOwn(customMessage, isAwait))
    );
  },
});

// ============================================================================
// comptimeAssert() — Compile-Time Build Assertions
// ============================================================================

// Re-export staticAssertMacro from @typesugar/macros to avoid duplicate registration
import { staticAssertMacro as _staticAssertMacro } from "@typesugar/macros";
export const staticAssertMacro = _staticAssertMacro;

// ============================================================================
// @testCases — Parameterized Test Generation
// ============================================================================

/** `<fn> (case #<n>: a=1, b="x")`, from the source text of the values. */
function caseLabel(
  ctx: MacroContext,
  values: Iterable<readonly [name: string | undefined, value: ts.Expression]>
): string {
  // Printing is used ONLY for this human-readable text (a string literal).
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  return Array.from(values, ([name, value]) => {
    const text = isSyntheticNode(value)
      ? printer.printNode(ts.EmitHint.Expression, value, ctx.sourceFile)
      : value.getText(ctx.sourceFile);
    return `${name === undefined ? "" : `${name}=`}${text.replace(/\s+/g, " ")}`;
  }).join(", ");
}

export const testCasesAttribute = defineAttributeMacro({
  name: "testCases",
  module: "@typesugar/testing",
  description: "Expand a single test function into multiple parameterized test cases",
  validTargets: ["function"] as AttributeTarget[],
  form: "retired",
  // Each case is a copy of the body, with the checks of its `requires:` block.
  expandAfter: ["contract"],

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (!ts.isFunctionDeclaration(target)) {
      ctx.reportError(target, "@testCases can only be applied to function declarations");
      return target;
    }

    if (args.length !== 1 || !ts.isArrayLiteralExpression(args[0])) {
      ctx.reportError(decorator, "@testCases expects a single array argument of test case objects");
      return target;
    }

    const f = ctx.factory;
    const casesArray = args[0] as ts.ArrayLiteralExpression;
    const fnName = target.name?.text ?? "anonymous";
    const body = target.body;
    const isAsync = (target.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

    if (!body) {
      ctx.reportError(target, "@testCases: function must have a body");
      return target;
    }
    reportTestCasesDecorator(ctx, decorator, target, casesArray);

    // The generated code reuses the original AST nodes, so macros inside the
    // body or the case values are still expanded.
    const statements: ts.Statement[] = [];

    for (let i = 0; i < casesArray.elements.length; i++) {
      const caseExpr = casesArray.elements[i];

      if (!ts.isObjectLiteralExpression(caseExpr)) {
        ctx.reportError(caseExpr, `@testCases: element ${i} must be an object literal`);
        continue;
      }

      const props = new Map<string, ts.Expression>();
      for (const prop of caseExpr.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          props.set(prop.name.text, prop.initializer);
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          props.set(prop.name.text, prop.name);
        }
      }

      // it("<fn> (case #<n>: <label>)", () => { let <param> = <value>; ...body })
      const bindings: ts.Statement[] = [];
      for (const p of target.parameters) {
        if (!ts.isIdentifier(p.name)) continue;
        const value = props.get(p.name.text);
        if (value === undefined) continue;
        bindings.push(constStatement(f, p.name.text, value, undefined, ts.NodeFlags.Let));
      }

      statements.push(
        f.createExpressionStatement(
          f.createCallExpression(f.createIdentifier("it"), undefined, [
            f.createStringLiteral(`${fnName} (case #${i + 1}: ${caseLabel(ctx, props)})`),
            f.createArrowFunction(
              isAsync ? [f.createModifier(ts.SyntaxKind.AsyncKeyword)] : undefined,
              undefined,
              [],
              undefined,
              f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
              f.createBlock([...bindings, ...body.statements], true)
            ),
          ])
        )
      );
    }

    // One Block rather than an array of statements: the transformer only
    // re-visits the FIRST node an attribute macro returns (extra statements
    // are spliced in un-visited), so with an array, macros in the body of
    // every case after the first would never expand. A block of `it(...)`
    // calls is equivalent at the top level of a test file.
    return f.createBlock(statements, true);
  },
});

/**
 * The names of `test`'s parameters, for the test titles: from its own syntax,
 * or from its type. Undefined for a parameter without one name (a pattern).
 */
function parameterNames(ctx: MacroContext, test: ts.Expression): Array<string | undefined> {
  const nameOf = (p: ts.Declaration | undefined) =>
    p && ts.isParameter(p) && ts.isIdentifier(p.name) && !p.dotDotDotToken
      ? p.name.text
      : undefined;
  if (ts.isArrowFunction(test) || ts.isFunctionExpression(test)) {
    // A `this` parameter takes no argument.
    return test.parameters.map(nameOf).filter((name) => name !== "this");
  }
  if (isSyntheticNode(test)) return [];
  const [signature] = ctx.typeChecker.getTypeAtLocation(test).getCallSignatures();
  return signature?.getParameters().map((p) => nameOf(p.valueDeclaration)) ?? [];
}

/** `e` without parentheses and what only the type checker reads: `as`, `satisfies`, `<T>`, `!`, `f<T>`. */
function unwrap(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isTypeAssertionExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isExpressionWithTypeArguments(e)
  ) {
    e = e.expression;
  }
  return e;
}

function asArrayLiteral(e: ts.Expression): ts.ArrayLiteralExpression | undefined {
  const list = unwrap(e);
  return ts.isArrayLiteralExpression(list) ? list : undefined;
}

/** The name `test` is written with: `t`, `suite.t`, `suite["t"]`. */
function writtenName(test: ts.Expression): string | undefined {
  if (ts.isIdentifier(test)) return test.text;
  if (ts.isPropertyAccessExpression(test)) return test.name.text;
  if (ts.isElementAccessExpression(test) && ts.isStringLiteralLike(test.argumentExpression)) {
    return test.argumentExpression.text;
  }
  return undefined;
}

const hasSpread = (list: ts.ArrayLiteralExpression) => list.elements.some(ts.isSpreadElement);

/**
 * `testCases(test, [[…], […]])`: the call form of `@testCases` (PEP-070 D2).
 * The function itself registers the tests; this adds, as its last argument,
 * what a function can't know: the file's own `it`, and for each case written
 * in the call the title that the decorator gives it.
 */
export const testCasesMacro = defineExpressionMacro({
  name: "testCases",
  module: "@typesugar/testing",
  cacheable: false, // depends on the names in scope, and on the function's declaration
  description: "Run a test function once per list of arguments, each as its own test",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (isStrayDecoratorCall(ctx, callExpr)) {
      ctx.reportError(
        callExpr,
        "testCases takes the test function and its cases: testCases(test, [[…], […]]). " +
          "This call only makes a decorator, so it runs no test."
      );
      return callExpr;
    }
    // One argument is the decorator, three are this macro's own output.
    if (args.length !== 2 || args.some(ts.isSpreadElement)) return callExpr;
    const [, cases] = args;
    const test = unwrap(args[0]);
    const f = ctx.factory;
    const context: ts.ObjectLiteralElementLike[] = [];
    if (ownTestFunctionInScope(ctx, callExpr, "it")) {
      context.push(f.createShorthandPropertyAssignment("it"));
    }
    const list = asArrayLiteral(cases);
    // After a spread, a case's number isn't its place in the list.
    if (list && !hasSpread(list)) {
      const params = parameterNames(ctx, test);
      const labels = list.elements.map((written) => {
        const values = asArrayLiteral(written);
        return values && !hasSpread(values)
          ? caseLabel(
              ctx,
              values.elements.map((v, j) => [params[j], v] as const)
            )
          : undefined;
      });
      if (labels.some((label) => label !== undefined)) {
        const name = writtenName(test);
        if (name !== undefined) {
          context.push(f.createPropertyAssignment("name", f.createStringLiteral(name)));
        }
        context.push(f.createPropertyAssignment("labels", dataToExpression(f, labels)));
      }
    }
    if (context.length === 0) return callExpr;
    return f.updateCallExpression(callExpr, callExpr.expression, callExpr.typeArguments, [
      ...args,
      f.createObjectLiteralExpression(context),
    ]);
  },
});

// ============================================================================
// assertSnapshot() — Snapshot Testing with Source Capture
// ============================================================================

/** The source file's path relative to the program's root directory, '/'-separated. */
function projectRelativePath(ctx: MacroContext): string {
  const norm = (p: string) => p.replace(/\\/g, "/");
  const file = norm(ctx.sourceFile.fileName);
  let root = norm(ctx.program.getCurrentDirectory());
  if (root && !root.endsWith("/")) root += "/";
  if (root && file.startsWith(root)) return file.slice(root.length);
  // Outside the project root: the basename is the only machine-independent part.
  return file.slice(file.lastIndexOf("/") + 1);
}

export const assertSnapshotMacro = defineExpressionMacro({
  name: "assertSnapshot",
  module: "@typesugar/testing",
  description:
    "Snapshot testing macro that captures the source expression text alongside the value",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length < 1 || args.length > 2) {
      ctx.reportError(
        callExpr,
        "assertSnapshot expects 1 or 2 arguments: assertSnapshot(expr) or assertSnapshot(expr, snapshotName)"
      );
      return callExpr;
    }

    const expr = args[0];
    const snapshotName = args.length === 2 ? args[1] : undefined;
    const factory = ctx.factory;

    // Capture the source text of the expression at compile time
    const exprSource = isSyntheticNode(expr) ? "<expression>" : expr.getText(ctx.sourceFile);

    // The label is part of the snapshot KEY, so it must be stable across
    // machines and edits: a project-relative path (not the absolute path of
    // whoever wrote the snapshot) and no line number (inserting a line above
    // must not orphan every snapshot below it). Vitest/Jest already number
    // repeated keys within a test.
    const fileName = projectRelativePath(ctx);

    // Generate:
    // expect(<expr>).toMatchSnapshot(
    //   `<file> — <exprSource>` + (snapshotName ? ` [${snapshotName}]` : "")
    // )
    const snapshotLabel = `${fileName} — ${exprSource}`;

    const snapshotArgs: ts.Expression[] = [];

    if (snapshotName) {
      // Template: `${snapshotLabel} [${snapshotName}]`
      snapshotArgs.push(
        factory.createTemplateExpression(factory.createTemplateHead(`${snapshotLabel} [`), [
          factory.createTemplateSpan(snapshotName, factory.createTemplateTail("]")),
        ])
      );
    } else {
      snapshotArgs.push(factory.createStringLiteral(snapshotLabel));
    }

    // Build: expect(<expr>).toMatchSnapshot(<label>)
    return factory.createCallExpression(
      factory.createPropertyAccessExpression(
        factory.createCallExpression(factory.createIdentifier("expect"), undefined, [expr]),
        "toMatchSnapshot"
      ),
      undefined,
      snapshotArgs
    );
  },
});

// ============================================================================
// typeAssert<T>() — Compile-Time Type Relationship Checks
// ============================================================================

export const typeAssertMacro = defineExpressionMacro({
  name: "typeAssert",
  module: "@typesugar/testing",
  description:
    "Assert type relationships at compile time — fails the build if the type constraint is not satisfied",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;
    const typeArgs = callExpr.typeArguments;

    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(
        callExpr,
        "typeAssert requires exactly one type argument: typeAssert<Condition>()"
      );
      return callExpr;
    }

    const typeArg = typeArgs[0];
    const type = ctx.typeChecker.getTypeFromTypeNode(typeArg);
    const typeStr = ctx.typeChecker.typeToString(type);

    // The type argument should resolve to `true` (literal type).
    // If it resolves to `false` or anything else, the assertion fails.
    if (type.isLiteral()) {
      const literalValue = (type as ts.LiteralType).value;
      // Boolean literals have value as boolean, strings/numbers have their respective types
      if ((literalValue as unknown) === true || literalValue === "true") {
        // Assertion passes — emit void 0
        return factory.createVoidExpression(factory.createNumericLiteral(0));
      }
    }

    // Check if it's the intrinsic `true` type (not a literal)
    if (typeStr === "true") {
      return factory.createVoidExpression(factory.createNumericLiteral(0));
    }

    // Check if it's `false` — definite failure
    if (typeStr === "false") {
      const sourceText = isSyntheticNode(typeArg) ? typeStr : typeArg.getText(ctx.sourceFile);
      ctx.reportError(
        callExpr,
        `Type assertion failed: typeAssert<${sourceText}> resolved to false`
      );
      return factory.createVoidExpression(factory.createNumericLiteral(0));
    }

    // If the type is `boolean` (union of true | false), it means the
    // type-level computation is ambiguous — warn but don't fail
    if (typeStr === "boolean") {
      const sourceText = isSyntheticNode(typeArg) ? typeStr : typeArg.getText(ctx.sourceFile);
      ctx.reportWarning(
        callExpr,
        `Type assertion ambiguous: typeAssert<${sourceText}> resolved to boolean (expected true)`
      );
    }

    // For any other type, it's a failure
    if (typeStr !== "true" && typeStr !== "boolean") {
      const sourceText = isSyntheticNode(typeArg) ? typeStr : typeArg.getText(ctx.sourceFile);
      ctx.reportError(
        callExpr,
        `Type assertion failed: typeAssert<${sourceText}> resolved to ${typeStr} (expected true)`
      );
    }

    return factory.createVoidExpression(factory.createNumericLiteral(0));
  },
});

// ============================================================================
// forAll() — Property-Based Test Runner
// ============================================================================

/**
 * `forAll` is an ordinary function (index.ts): the call is left as written.
 * The name stays registered because the playground's compile endpoint refuses
 * to start when a macro it expects is missing.
 */
export const forAllMacro = defineExpressionMacro({
  name: "forAll",
  module: "@typesugar/testing",
  description: "Run a property-based test over generated values (an ordinary function call)",
  expand: (_ctx, callExpr) => callExpr,
});

// ============================================================================
// assertType<T>(value) — Runtime Type Assertion with Detailed Diagnostics
// ============================================================================

type Literal = string | number | boolean | null | undefined;
type Check = "string" | "number" | "boolean" | "bigint" | "symbol" | "array";

/**
 * Describe `type` as primitive checks + allowed literal values, or return
 * "any" (unchecked) / null (not a primitive type).
 */
function primitiveShape(
  checker: ts.TypeChecker,
  type: ts.Type
): { checks: Check[]; literals: Literal[] } | "any" | null {
  const parts = type.isUnion() ? type.types : [type];
  const checks = new Set<Check>();
  const literals: Literal[] = [];
  for (const t of parts) {
    const fl = t.flags;
    if (fl & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "any";
    if (t.isStringLiteral()) literals.push(t.value);
    else if (t.isNumberLiteral()) literals.push(t.value);
    else if (fl & ts.TypeFlags.BooleanLiteral) literals.push(booleanLiteralValue(t)!);
    else if (fl & ts.TypeFlags.StringLike) checks.add("string");
    else if (fl & ts.TypeFlags.NumberLike) checks.add("number");
    else if (fl & ts.TypeFlags.BooleanLike) checks.add("boolean");
    else if (fl & ts.TypeFlags.BigIntLike) checks.add("bigint");
    else if (fl & ts.TypeFlags.ESSymbolLike) checks.add("symbol");
    else if (fl & ts.TypeFlags.Null) literals.push(null);
    else if (fl & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) literals.push(undefined);
    else if (checker.isArrayType(t) || checker.isTupleType(t)) checks.add("array");
    else return null;
  }
  return { checks: [...checks], literals };
}

/** Build the runtime `__TypeSpec` (as plain data) for `type`. */
function typeSpecFor(checker: ts.TypeChecker, type: ts.Type, location: ts.Node): unknown {
  const prim = primitiveShape(checker, type);
  if (prim === "any") return { kind: "any" };
  if (prim) {
    if (prim.checks.length === 1 && prim.checks[0] === "array" && prim.literals.length === 0) {
      return { kind: "array" };
    }
    return { kind: "primitive", ...prim };
  }
  if (type.isUnion()) {
    // A union mixing object and primitive members (or several object shapes)
    // has no single field list to check; only common properties are reliable.
    const allObjects = type.types.every((t) => (t.flags & ts.TypeFlags.Object) !== 0);
    if (!allObjects) return { kind: "any" };
  }

  const fields = checker.getPropertiesOfType(type).map((prop) => {
    const propType = checker.getTypeOfSymbolAtLocation(prop, location);
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const shape = primitiveShape(
      checker,
      optional ? checker.getNonNullableType(propType) : propType
    );
    const usable = shape && shape !== "any" ? shape : { checks: [], literals: [] };
    return {
      name: prop.name,
      type: checker.typeToString(propType),
      optional,
      checks: usable.checks,
      literals: usable.literals,
    };
  });
  return { kind: "object", fields };
}

/**
 * `assertType<T>(value)` uses compile-time type information to validate that
 * a runtime value matches the expected structure. On failure, it produces
 * rich diagnostics showing exactly which fields are missing, have wrong
 * types, or have unexpected values.
 *
 * Primitive and literal types (`assertType<number>(5)`, `assertType<"a" | "b">(x)`)
 * are checked by `typeof` / value; object types field by field (including
 * literal-typed fields such as `{ kind: "click" }`).
 *
 * @example
 * ```typescript
 * interface User {
 *   id: number;
 *   name: string;
 *   email?: string;
 * }
 *
 * // Passes if valid
 * assertType<User>({ id: 1, name: "Alice" });
 *
 * // Fails with detailed diagnostics:
 * // "Type assertion failed for 'User':
 * //   - Field 'id': expected number, got string
 * //   - Field 'name': missing (required, expected string)"
 * assertType<User>({ id: "not-a-number" });
 * ```
 */
export const assertTypeMacro = defineExpressionMacro({
  name: "assertType",
  module: "@typesugar/testing",
  description:
    "Assert that a value matches a type at runtime with detailed field-level diagnostics",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const f = ctx.factory;
    const typeArgs = callExpr.typeArguments;

    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(
        callExpr,
        "assertType requires exactly one type argument: assertType<T>(value)"
      );
      return callExpr;
    }

    if (args.length < 1 || args.length > 2) {
      ctx.reportError(
        callExpr,
        "assertType expects 1 or 2 arguments: assertType<T>(value) or assertType<T>(value, message)"
      );
      return callExpr;
    }

    const typeArg = typeArgs[0];
    if (isSyntheticNode(typeArg)) {
      ctx.reportWarning(
        callExpr,
        "assertType<T>(): the type argument is macro-generated and cannot be resolved by the type checker; left as the runtime call"
      );
      return callExpr;
    }

    const checker = ctx.typeChecker;
    const type = checker.getTypeFromTypeNode(typeArg);
    const spec = typeSpecFor(checker, type, callExpr);

    // __assertTypeCheck(<value>, "<T as text>", <spec literal>[, <message>])
    const callArgs: ts.Expression[] = [
      args[0],
      f.createStringLiteral(checker.typeToString(type)),
      dataToExpression(f, spec),
    ];
    if (args.length === 2) callArgs.push(args[1]);
    return f.createCallExpression(runtimeRef(ctx, "__assertTypeCheck"), undefined, callArgs);
  },
});

// ============================================================================
// typeInfo<T>() — Compile-Time Type Reflection
// ============================================================================

// Re-export typeInfoMacro from @typesugar/macros to avoid duplicate registration
export { typeInfoMacro } from "@typesugar/macros";

// ============================================================================
// @mock — Generate Mock Implementations from Interfaces
// ============================================================================

/** Names of the callable (method / function-valued) properties of `type`. */
function methodNamesOf(checker: ts.TypeChecker, type: ts.Type, location: ts.Node): string[] {
  const names: string[] = [];
  for (const prop of checker.getPropertiesOfType(type)) {
    // Symbol-keyed members ("__@iterator@12") have no string key to mock by.
    if (prop.name.startsWith("__@")) continue;
    // An optional method's type is `F | undefined`, which has no signatures.
    const propType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(prop, location));
    if (propType.getCallSignatures().length > 0) names.push(prop.name);
  }
  return names;
}

/** `createMockObject<T>(["m1", "m2", ...])` */
function createMockObjectCall(
  ctx: MacroContext,
  typeNode: ts.TypeNode,
  methodNames: readonly string[],
  defaults?: ts.Expression
): ts.Expression {
  const f = ctx.factory;
  const args: ts.Expression[] = [
    f.createArrayLiteralExpression(methodNames.map((n) => f.createStringLiteral(n))),
  ];
  if (defaults) args.push(defaults);
  return f.createCallExpression(runtimeRef(ctx, "createMockObject"), [typeNode], args);
}

/**
 * `@mock` decorator that generates a mock implementation from an interface
 * or class declaration: a retired form (TS9232), for which `mock<T>()` is
 * written. The mock tracks all method calls and allows stubbing
 * return values.
 *
 * @example
 * ```typescript
 * @mock
 * interface UserService {
 *   getUser(id: string): Promise<User>;
 *   createUser(data: UserInput): Promise<User>;
 * }
 *
 * // Generates (createMockObject is imported from @typesugar/testing):
 * // const mockUserService = createMockObject<UserService>(["getUser", "createUser"]);
 *
 * // Usage in tests:
 * mockUserService.getUser.mockReturnValue(Promise.resolve(testUser));
 * await mockUserService.getUser("123");
 * expect(mockUserService._calls.getUser).toEqual([["123"]]);
 * ```
 */
export const mockAttribute = defineAttributeMacro({
  name: "mock",
  module: "@typesugar/testing",
  description:
    "Generate a mock implementation from an interface or class with call tracking and stubbing support",
  validTargets: ["interface", "class"] as AttributeTarget[],
  form: "retired",

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const f = ctx.factory;

    if (!(ts.isInterfaceDeclaration(target) || (ts.isClassDeclaration(target) && target.name))) {
      ctx.reportError(target, "@mock can only be applied to named interfaces or classes");
      return target;
    }
    const typeName = target.name!.text;
    if (isSyntheticNode(target)) {
      ctx.reportWarning(
        target,
        `@mock: '${typeName}' is macro-generated and cannot be inspected by the type checker; no mock was generated`
      );
      return target;
    }

    const type = ctx.typeChecker.getTypeAtLocation(target);
    const methodNames = methodNamesOf(ctx.typeChecker, type, target);

    // One mock stands for every instantiation of a generic type.
    const typeArgs = target.typeParameters?.map(() =>
      f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)
    );

    let mockVarName = `mock${typeName}`;
    if (args.length > 0 && ts.isStringLiteral(args[0])) {
      mockVarName = args[0].text;
    }
    reportMockDecorator(ctx, decorator, target, mockVarName);

    return [
      target,
      constStatement(
        f,
        mockVarName,
        createMockObjectCall(ctx, f.createTypeReferenceNode(typeName, typeArgs), methodNames)
      ),
    ];
  },
});

/**
 * Expression macro to create a mock implementation of a type at runtime.
 *
 * @example
 * ```typescript
 * const mockUser = mock<UserService>();
 * mockUser.getUser.mockReturnValue(Promise.resolve(testUser));
 *
 * // Optional defaults: function members become the persistent implementation
 * const repo = mock<UserRepo>({ get: async (id) => ({ id }) });
 * ```
 */
export const mockExpressionMacro = defineExpressionMacro({
  name: "mock",
  module: "@typesugar/testing",
  description: "Create a mock implementation of a type with call tracking and stubbing support",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const typeArgs = callExpr.typeArguments;

    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(callExpr, "mock<T>() requires exactly one type argument");
      return callExpr;
    }
    if (args.length > 1) {
      ctx.reportError(callExpr, "mock<T>() takes at most one argument (the defaults object)");
      return callExpr;
    }

    const typeArg = typeArgs[0];
    if (isSyntheticNode(typeArg)) {
      ctx.reportWarning(
        callExpr,
        "mock<T>(): the type argument is macro-generated and cannot be resolved by the type checker; left as the runtime call"
      );
      return callExpr;
    }

    const type = ctx.typeChecker.getTypeFromTypeNode(typeArg);
    return createMockObjectCall(
      ctx,
      typeArg,
      methodNamesOf(ctx.typeChecker, type, callExpr),
      args[0]
    );
  },
});

// ============================================================================
// Mock Helper Types and Functions — re-exported from index.ts (canonical)
// ============================================================================

export { type MockOf, type MockFn, createMockFn, mock } from "./index.js";

// ============================================================================
// Registration
// ============================================================================

// Primary macros
globalRegistry.register(assertMacro);
globalRegistry.register(ArbitraryDerive);
// Note: staticAssertMacro is re-exported from @typesugar/macros and already registered there
globalRegistry.register(testCasesAttribute);
globalRegistry.register(testCasesMacro);
globalRegistry.register(assertSnapshotMacro);
globalRegistry.register(typeAssertMacro);
globalRegistry.register(forAllMacro);
globalRegistry.register(assertTypeMacro);
// Note: typeInfoMacro is re-exported from @typesugar/macros and already registered there
globalRegistry.register(mockAttribute);
globalRegistry.register(mockExpressionMacro);
