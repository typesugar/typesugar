/**
 * Type Fact Extraction (BUILD-TIME ONLY)
 *
 * Walks the TypeScript AST to extract known facts from `Refined<T, Brand>`
 * parameter types. When a parameter is typed as `Positive`, we know `param > 0`,
 * which lets the prover skip runtime checks guaranteed by the type system.
 *
 * The facts come from the refined type's own declaration (`@refinement`,
 * `@widens`; see `./refinement-index.ts`), found through the checker from the
 * parameter's type annotation: a renamed import or local alias of a refined
 * type keeps its facts, and two packages' same-named refined types keep
 * theirs apart.
 *
 * A type describes a value when it was made; a fact must hold where it is
 * used. So a parameter gives facts only when nothing between the two can break
 * them: its base is an immutable primitive, or the refined type says its values
 * are `@frozen` (then only facts about the value's own properties, where those
 * hold primitives). A `NonEmptyArray` gives none, because `xs.pop()` is legal
 * on it. Nor does a parameter that can receive a value its type excludes with
 * no cast (`./receivers.ts`).
 *
 * This module imports `typescript` and is therefore part of the
 * `@typesugar/contracts/macros` (build-time) entry — never the `.` runtime entry.
 */

import * as ts from "typescript";
import { isSyntheticNode, type MacroContext } from "@typesugar/core";
import type { TypeFact } from "./type-facts.js";
import { checksFunctionParameters, mayReceiveWiderValue } from "./receivers.js";
import {
  canBeNullish,
  fixedPropertyType,
  isImmutablePrimitive,
  isRedeclared,
  namesAssignedIn,
} from "./stability.js";
import {
  resolveRefinement,
  refinementFacts,
  markPropertyReported,
  takeUnreportedProblems,
  type RefinementUse,
} from "./refinement-index.js";

export interface ExtractTypeFactsOptions {
  /**
   * Parameter names whose entry-state facts must NOT be used (e.g. for a
   * postcondition: parameters reassigned in the body, or shadowed by the
   * `ensures` result parameter).
   */
  exclude?: ReadonlySet<string>;
}

/** A parameter typed as a refined type, and the facts that gives. */
export interface ParameterRefinement {
  readonly parameter: ts.ParameterDeclaration;
  readonly name: string;
  /** The refined type the parameter's annotation resolves to. */
  readonly use: RefinementUse;
  /** Its facts about the parameter: its own predicate's, then those it widens to. */
  readonly facts: readonly TypeFact[];
}

/**
 * The refined types of a function's parameters, with their facts. Malformed
 * tags on a refined type are reported (once per program) at the first
 * parameter that uses it.
 */
export function extractParameterRefinements(
  ctx: MacroContext,
  fn: ts.SignatureDeclaration,
  options: ExtractTypeFactsOptions = {}
): ParameterRefinement[] {
  const out: ParameterRefinement[] = [];
  // A later parameter's default can assign this one before the body starts:
  // `(x: Positive, y = (x = -5 as Positive))`.
  const assigned = namesAssignedIn(fn.parameters);
  if (!assigned || !checksFunctionParameters(ctx.program.getCompilerOptions())) return out;

  for (const param of fn.parameters) {
    // Destructuring patterns and rest parameters have no single name the
    // predicate could talk about.
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken) continue;
    // One that a caller may leave out can also be passed anything: with no cast,
    // `f(x: Positive = one)` is a `() => void`, and `[-5].map` takes one of those.
    if (param.initializer || param.questionToken) continue;
    const paramName = param.name.text;
    if (options.exclude?.has(paramName) || assigned.has(paramName)) continue;
    // The checker can throw on macro-synthesized nodes (CLAUDE.md); a
    // synthesized parameter simply contributes no facts.
    if (isSyntheticNode(param)) continue;

    const type = ctx.typeChecker.getTypeAtLocation(param);
    // Only a refined type (one carrying the `Refined` brand) gives facts.
    if (!isRefinedType(ctx.typeChecker, type, param)) continue;
    // `x?: Positive`, or any parameter without strictNullChecks, can be
    // undefined with no cast; and `var x` in the body is this same variable.
    if (canBeNullish(ctx.typeChecker, type) || isRedeclared(ctx.typeChecker, param)) continue;

    if (mayReceiveWiderValue(ctx.typeChecker, param)) continue;

    const use = resolveRefinement(ctx.program, type, param.type);
    if (!use) continue;
    for (const problem of takeUnreportedProblems(ctx.program, use.refinement)) {
      ctx.reportWarning(param, `Refined type ${use.refinement.name}: ${problem}`);
    }
    const immutable = isImmutablePrimitive(type);
    if (!immutable && !use.refinement.frozen) continue;
    const fixedProperty = (name: string): ts.Type | undefined => {
      const held = fixedPropertyType(ctx.program, type, name, param);
      if (!held && markPropertyReported(ctx.program, use.refinement, name)) {
        ctx.reportWarning(
          param,
          `Refined type ${use.refinement.name}: @frozen: '${name}' can change in a frozen value ` +
            `(it holds an object, or reads state outside the value's own properties), so a ` +
            `predicate that reads it gives no facts`
        );
      }
      return held;
    };
    out.push({
      parameter: param,
      name: paramName,
      use,
      facts: refinementFacts(ctx.program, use, paramName, {
        // The function as written: `fn` may be rebuilt by another macro, but
        // its parameters keep their place in the original.
        scope: scopeOf(param),
        type,
        fixedProperty: immutable ? undefined : fixedProperty,
      }),
    });
  }

  return out;
}

/** The scope a parameter's conditions are written in: its function's body. */
function scopeOf(param: ts.ParameterDeclaration): ts.Node {
  const fn = param.parent as ts.FunctionLikeDeclaration | undefined;
  return fn?.body ?? param;
}

/**
 * Extract type facts from a function's parameters.
 * Looks for Refined<Base, Brand> types and maps them to known predicates.
 */
export function extractTypeFacts(
  ctx: MacroContext,
  fn: ts.SignatureDeclaration,
  options: ExtractTypeFactsOptions = {}
): TypeFact[] {
  return extractParameterRefinements(ctx, fn, options).flatMap((p) => p.facts);
}

/**
 * Is this the `[__refined__]` brand property of `Refined<Base, Brand>`?
 *
 * `__refined__` is declared as a `unique symbol`, so the property's
 * `escapedName` is `__@__refined__@<id>` and `prop.name === "__refined__"`
 * never matched (deep review 2026-10, effect-contracts #7). Identify it by
 * its declaration instead: a property signature with the computed name
 * `[__refined__]` (or, for hand-written shapes, the plain name).
 */
function isRefinedBrandProperty(prop: ts.Symbol): boolean {
  for (const decl of prop.getDeclarations() ?? []) {
    if (!ts.isPropertySignature(decl) && !ts.isPropertyDeclaration(decl)) continue;
    const name = decl.name;
    if (ts.isComputedPropertyName(name)) {
      const expr = name.expression;
      if (ts.isIdentifier(expr) && expr.text === "__refined__") return true;
    } else if (ts.isIdentifier(name) && name.text === "__refined__") {
      return true;
    }
  }
  return false;
}

/**
 * Is `type` a refined type: does it carry the `Refined` brand property with a
 * single string-literal brand? Read through the checker. The brand string
 * itself is not used to find facts (they come from the declaration).
 */
function isRefinedType(checker: ts.TypeChecker, type: ts.Type, location: ts.Node): boolean {
  // Unions (e.g. an optional `x?: Positive` is `Positive | undefined`) give no
  // fact: the predicate would not hold for the other members.
  if (type.isUnion()) return false;

  for (const prop of type.getProperties()) {
    if (!isRefinedBrandProperty(prop)) continue;
    const propType = checker.getTypeOfSymbolAtLocation(prop, location);
    return propType.isStringLiteral();
  }
  return false;
}
