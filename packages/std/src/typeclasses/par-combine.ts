/**
 * ParCombine Typeclass
 *
 * Defines how to combine multiple independent effects of the same type constructor
 * into a single effect. Used by the `par:/yield:` macro for parallel applicative
 * comprehensions.
 *
 * ## Instances
 *
 * Built-in instances:
 * - Promise — Promise.all + .then()
 * - AsyncIterable — Array.fromAsync + Promise.all + .then()
 * - Array — cartesian product
 * - Iterable — collect to arrays, then cartesian product
 *
 * ## Usage with par:/yield:
 *
 * ```typescript
 * par: {
 *   user   << fetchUser(id)
 *   config << loadConfig()
 * }
 * yield: ({ user, config })
 * // Promise: Promise.all([...]).then(([user, config]) => ({ user, config }))
 * ```
 *
 * @internal
 */

import * as ts from "typescript";
import { createGenericRegistry, type GenericRegistry } from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";
import type { BindStep, MapStep } from "../macros/comprehension-utils.js";
import {
  createArrowFn,
  createIIFE,
  isNamesake,
  wrapInMapSteps,
  createMethodCall,
  createTupleBindingPattern,
} from "../macros/comprehension-utils.js";
import {
  type ParCombine,
  parCombinePromise,
  parCombineAsyncIterable,
  parCombineArray,
  parCombineIterable,
} from "./par-combine-instances.js";

// ============================================================================
// ParCombine Typeclass + runtime instances
// ============================================================================
//
// The `ParCombine` interface and the built-in runtime instances live in the
// `typescript`-free `par-combine-instances.ts` (PEP-050 Case-1). This module
// (which imports `typescript` for the compile-time builders) re-exports them so
// existing importers of `par-combine.ts` keep working.

export {
  type ParCombine,
  parCombinePromise,
  parCombineAsyncIterable,
  parCombineArray,
  parCombineIterable,
} from "./par-combine-instances.js";

// ============================================================================
// Std-local builder map
// ============================================================================
// Maps type-constructor brands to zero-cost AST builders for par:/yield:.
// Instance *resolution* is scope-based (PEP-052, resolveDoNotationInstance);
// this map only supplies the optimized emission strategy for std builtins.

export type ParCombineBuilder = (
  ctx: MacroContext,
  steps: (BindStep | MapStep)[],
  returnExpr: ts.Expression
) => ts.Expression;

type ParCombineEntry = {
  instance: ParCombine<unknown>;
  builder: ParCombineBuilder;
};

const parCombineRegistry: GenericRegistry<string, ParCombineEntry> = createGenericRegistry({
  name: "ParCombineRegistry",
  duplicateStrategy: "replace",
});

function registerBuiltin(
  name: string,
  instance: ParCombine<unknown>,
  builder: ParCombineBuilder
): void {
  parCombineRegistry.set(name, { instance, builder });
}

// Register built-in instances with their zero-cost builders
registerBuiltin("Promise", parCombinePromise as ParCombine<unknown>, buildPromiseAll);
registerBuiltin(
  "AsyncIterable",
  parCombineAsyncIterable as ParCombine<unknown>,
  buildAsyncIterableAll
);
registerBuiltin("Array", parCombineArray as ParCombine<unknown>, buildCartesianProduct);
registerBuiltin("Iterable", parCombineIterable as ParCombine<unknown>, buildIterableParCombine);

// remove-in 1.0.0: getParCombine
/**
 * Get a ParCombine instance by type constructor name.
 *
 * @deprecated Instance resolution is scope-based (PEP-052); prefer an @impl
 * instance in scope. This function is maintained for backward compatibility.
 */
export function getParCombine(name: string): ParCombine<unknown> | undefined {
  return parCombineRegistry.get(name)?.instance;
}

/**
 * Get the std-local zero-cost AST builder for binds of `type`, whose name is
 * `brand`, if any. Consumed by the par:/yield: macro to emit optimized code for
 * std builtins (Promise, AsyncIterable, Array, Iterable), and not for another
 * type of that name.
 */
export function getStdParCombineBuilder(
  ctx: MacroContext,
  brand: string,
  type: ts.Type | undefined
): ParCombineBuilder | undefined {
  return isNamesake(ctx, brand, type) ? undefined : parCombineRegistry.get(brand)?.builder;
}

// ============================================================================
// Builders (zero-cost code generation)
// ============================================================================

function buildPromiseAll(
  ctx: MacroContext,
  steps: (BindStep | MapStep)[],
  returnExpr: ts.Expression
): ts.Expression {
  const { factory } = ctx;
  const bindSteps = steps.filter((s): s is BindStep => s.kind === "bind");
  const mapSteps = steps.filter((s): s is MapStep => s.kind === "map");

  let yieldExpr = returnExpr;
  for (let i = mapSteps.length - 1; i >= 0; i--) {
    const step = mapSteps[i];
    yieldExpr = createIIFE(factory, step.name, yieldExpr, step.expression);
  }

  if (bindSteps.length === 0) return yieldExpr;

  if (bindSteps.length === 1) {
    return factory.createCallExpression(
      factory.createPropertyAccessExpression(bindSteps[0].effect, factory.createIdentifier("then")),
      undefined,
      [createArrowFn(factory, bindSteps[0].name, yieldExpr)]
    );
  }

  const allCall = factory.createCallExpression(
    factory.createPropertyAccessExpression(
      factory.createIdentifier("Promise"),
      factory.createIdentifier("all")
    ),
    undefined,
    [factory.createArrayLiteralExpression(bindSteps.map((s) => s.effect))]
  );

  const destructuredParam = factory.createParameterDeclaration(
    undefined,
    undefined,
    createTupleBindingPattern(
      factory,
      bindSteps.map((s) => s.name)
    )
  );

  return factory.createCallExpression(
    factory.createPropertyAccessExpression(allCall, factory.createIdentifier("then")),
    undefined,
    [
      factory.createArrowFunction(
        undefined,
        undefined,
        [destructuredParam],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        yieldExpr
      ),
    ]
  );
}

function buildAsyncIterableAll(
  ctx: MacroContext,
  steps: (BindStep | MapStep)[],
  returnExpr: ts.Expression
): ts.Expression {
  const { factory } = ctx;
  const bindSteps = steps.filter((s): s is BindStep => s.kind === "bind");
  const mapSteps = steps.filter((s): s is MapStep => s.kind === "map");

  let yieldExpr = returnExpr;
  for (let i = mapSteps.length - 1; i >= 0; i--) {
    const step = mapSteps[i];
    yieldExpr = createIIFE(factory, step.name, yieldExpr, step.expression);
  }

  if (bindSteps.length === 0) return yieldExpr;

  // Emit inline async collection (works in es2022, no Array.fromAsync dependency)
  const createCollectAsync = (expr: ts.Expression): ts.Expression => {
    const iterParam = factory.createParameterDeclaration(
      undefined,
      undefined,
      factory.createIdentifier("__iter")
    );
    const resultVar = factory.createVariableDeclaration(
      factory.createIdentifier("__r"),
      undefined,
      undefined,
      factory.createArrayLiteralExpression([])
    );
    const forOfStmt = factory.createForOfStatement(
      factory.createToken(ts.SyntaxKind.AwaitKeyword),
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            factory.createIdentifier("__x"),
            undefined,
            undefined,
            undefined
          ),
        ],
        ts.NodeFlags.Const
      ),
      factory.createIdentifier("__iter"),
      factory.createBlock([
        factory.createExpressionStatement(
          factory.createCallExpression(
            factory.createPropertyAccessExpression(
              factory.createIdentifier("__r"),
              factory.createIdentifier("push")
            ),
            undefined,
            [factory.createIdentifier("__x")]
          )
        ),
      ])
    );
    const returnStmt = factory.createReturnStatement(factory.createIdentifier("__r"));
    const block = factory.createBlock(
      [
        factory.createVariableStatement(
          undefined,
          factory.createVariableDeclarationList([resultVar], ts.NodeFlags.Const)
        ),
        forOfStmt,
        returnStmt,
      ],
      true
    );
    const asyncArrow = factory.createArrowFunction(
      [factory.createToken(ts.SyntaxKind.AsyncKeyword)],
      undefined,
      [iterParam],
      undefined,
      factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      block
    );
    return factory.createCallExpression(
      factory.createParenthesizedExpression(asyncArrow),
      undefined,
      [expr]
    );
  };

  if (bindSteps.length === 1) {
    const collected = createCollectAsync(bindSteps[0].effect);
    return factory.createCallExpression(
      factory.createPropertyAccessExpression(collected, factory.createIdentifier("then")),
      undefined,
      [createArrowFn(factory, bindSteps[0].name, yieldExpr)]
    );
  }

  const allCall = factory.createCallExpression(
    factory.createPropertyAccessExpression(
      factory.createIdentifier("Promise"),
      factory.createIdentifier("all")
    ),
    undefined,
    [factory.createArrayLiteralExpression(bindSteps.map((s) => createCollectAsync(s.effect)))]
  );

  const destructuredParam = factory.createParameterDeclaration(
    undefined,
    undefined,
    createTupleBindingPattern(
      factory,
      bindSteps.map((s) => s.name)
    )
  );

  return factory.createCallExpression(
    factory.createPropertyAccessExpression(allCall, factory.createIdentifier("then")),
    undefined,
    [
      factory.createArrowFunction(
        undefined,
        undefined,
        [destructuredParam],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        yieldExpr
      ),
    ]
  );
}

/**
 * Every combination of what the binds hold, the first bind's outermost:
 *
 *     ((as, bs) => as.flatMap((a) => bs.map((b) => expr)))(effectA, effectB)
 *
 * Each effect is evaluated once, and TypeScript infers `a` and `b` from the
 * call's arguments. `toArray` makes an array of an effect that isn't one, once
 * all of them are evaluated: `(x, y, as = Array.from(x), bs = Array.from(y)) => …`.
 */
function buildCartesianProduct(
  ctx: MacroContext,
  steps: (BindStep | MapStep)[],
  returnExpr: ts.Expression,
  toArray?: (effect: ts.Expression) => ts.Expression
): ts.Expression {
  const { factory } = ctx;
  const binds = steps.filter((s): s is BindStep => s.kind === "bind");
  const body = wrapInMapSteps(factory, steps, returnExpr);
  if (binds.length === 0) return body;

  if (binds.length === 1) {
    const [{ name, effect }] = binds;
    const array = toArray?.(effect) ?? effect;
    return createMethodCall(factory, array, "map", createArrowFn(factory, name, body));
  }
  const parameter = (name: ts.Identifier, initializer?: ts.Expression) =>
    factory.createParameterDeclaration(
      undefined,
      undefined,
      name,
      undefined,
      undefined,
      initializer
    );
  const effects = toArray ? binds.map(() => ctx.generateUniqueName("effect")) : [];
  const names = binds.map(() => ctx.generateUniqueName("values"));
  const product = binds.reduceRight((inner, bind, i) => {
    const method = i === binds.length - 1 ? "map" : "flatMap";
    return createMethodCall(factory, names[i], method, createArrowFn(factory, bind.name, inner));
  }, body);
  const combine = factory.createArrowFunction(
    undefined,
    undefined,
    [
      ...effects.map((name) => parameter(name)),
      ...names.map((name, i) => parameter(name, toArray?.(effects[i]))),
    ],
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    product
  );
  return factory.createCallExpression(
    factory.createParenthesizedExpression(combine),
    undefined,
    binds.map((bind) => bind.effect)
  );
}

function buildIterableParCombine(
  ctx: MacroContext,
  steps: (BindStep | MapStep)[],
  returnExpr: ts.Expression
): ts.Expression {
  const { factory } = ctx;
  return buildCartesianProduct(ctx, steps, returnExpr, (effect) =>
    createMethodCall(factory, factory.createIdentifier("Array"), "from", effect)
  );
}
