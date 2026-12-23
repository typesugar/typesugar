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
import { isSyntheticNode, refinedBrandOf, type MacroContext } from "@typesugar/core";
import { elementTypeOf } from "./quantifiers.js";
import { trustOf, type TypeFact } from "./type-facts.js";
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
  /** The name that facts have for a parameter, where that is not its own. */
  nameOf?: (parameter: ts.ParameterDeclaration) => string;
  /** Leave what is wrong with a refined type's tags for the contract macros to report. */
  isQuiet?: boolean;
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
  for (const { param, name: paramName, type } of trustedParameters(ctx, fn, options)) {
    // Only a refined type (one carrying the `Refined` brand) gives facts.
    if (!isRefinedType(ctx.typeChecker, type, param)) continue;
    if (mayReceiveWiderValue(ctx.typeChecker, param)) continue;
    const use = resolveRefinement(ctx.program, type, param.type);
    if (!use) continue;
    if (!options.isQuiet) reportProblems(ctx, use, param);
    const immutable = isImmutablePrimitive(type);
    if (!immutable && !use.refinement.frozen) continue;
    const fixedProperty = (name: string): ts.Type | undefined => {
      const held = fixedPropertyType(ctx.program, type, name, param);
      if (!held && !options.isQuiet && markPropertyReported(ctx.program, use.refinement, name)) {
        ctx.reportWarning(
          param,
          `Refined type ${use.refinement.name}: @frozen: '${name}' can change in a frozen value ` +
            `(it holds an object, or reads state outside the value's own properties), so a ` +
            `predicate that reads it gives no facts`
        );
      }
      return held;
    };
    const factsAs = (name: string): TypeFact[] =>
      refinementFacts(ctx.program, use, name, {
        // The function as written: `fn` may be rebuilt by another macro, but
        // its parameters keep their place in the original.
        scope: scopeOf(param),
        type,
        fixedProperty: immutable ? undefined : fixedProperty,
      });
    const name = options.nameOf?.(param) ?? paramName;
    const own = factsAs(paramName);
    out.push({
      parameter: param,
      name,
      use,
      facts:
        name === paramName
          ? own
          : // Under another name, but said to rely on what the user wrote.
            factsAs(name).map((fact, i) => ({ ...fact, trusts: trustOf(own[i]) })),
    });
  }

  return out;
}

/** A parameter that is a frozen array of refined values, and the facts about each. */
export interface ElementRefinement {
  readonly parameter: ts.ParameterDeclaration;
  /** The type of the array, as it is written. */
  readonly type: string;
  /** The facts about an element that has the name `element` in them. */
  facts(element: string): readonly TypeFact[];
}

/**
 * The parameters whose type is a `@frozen` array of refined primitives, such as
 * `Vec<Positive, 3>`. Any other array says nothing of its elements, not even when
 * the function is entered: with no cast, a caller can write
 * `const ns: number[] = positives; ns[0] = -5` and then pass `positives`.
 */
export function extractElementRefinements(
  ctx: MacroContext,
  fn: ts.SignatureDeclaration,
  options: Pick<ExtractTypeFactsOptions, "isQuiet"> = {}
): ElementRefinement[] {
  const { program, typeChecker: checker } = ctx;
  const out: ElementRefinement[] = [];
  for (const { param, type } of trustedParameters(ctx, fn)) {
    // The brand says that a constructor made the array. It may be of any length,
    // as in `Vec<Positive, number>`.
    if (!refinedBrandOf(type)) continue;
    if (!resolveRefinement(program, type, param.type)?.refinement.frozen) continue;
    const element = elementTypeOf(checker, type);
    if (!element || !isRefinedType(checker, element, param) || !isImmutablePrimitive(element)) {
      continue;
    }
    if (canBeNullish(checker, element) || mayReceiveWiderValue(checker, param)) continue;
    const use = resolveRefinement(program, element);
    if (!use) continue;
    if (!options.isQuiet) reportProblems(ctx, use, param);
    out.push({
      parameter: param,
      type: param.type?.getText() ?? checker.typeToString(type),
      facts: (name) =>
        refinementFacts(program, use, name, { scope: scopeOf(param), type: element }),
    });
  }
  return out;
}

/**
 * The parameters that hold, when `fn` is entered, a value of the type written
 * for them: plain names that every caller gives a value, and no later default
 * assigns.
 */
function trustedParameters(
  ctx: MacroContext,
  fn: ts.SignatureDeclaration,
  options: ExtractTypeFactsOptions = {}
): Array<{ param: ts.ParameterDeclaration; name: string; type: ts.Type }> {
  // A later parameter's default can assign this one before the body starts:
  // `(x: Positive, y = (x = -5 as Positive))`.
  const assigned = namesAssignedIn(fn.parameters);
  if (!assigned || !checksFunctionParameters(ctx.program.getCompilerOptions())) return [];
  return fn.parameters.flatMap((param) => {
    // Destructuring patterns and rest parameters have no single name the
    // predicate could talk about.
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken) return [];
    // One that a caller may leave out can also be passed anything: with no cast,
    // `f(x: Positive = one)` is a `() => void`, and `[-5].map` takes one of those.
    if (param.initializer || param.questionToken) return [];
    const name = param.name.text;
    if (options.exclude?.has(name) || assigned.has(name)) return [];
    // The checker can throw on macro-synthesized nodes (CLAUDE.md); a
    // synthesized parameter simply contributes no facts.
    if (isSyntheticNode(param)) return [];
    const type = ctx.typeChecker.getTypeAtLocation(param);
    // `x?: Positive`, or any parameter without strictNullChecks, can be
    // undefined with no cast; and `var x` in the body is this same variable.
    if (canBeNullish(ctx.typeChecker, type) || isRedeclared(ctx.typeChecker, param)) return [];
    return [{ param, name, type }];
  });
}

/** Report, once per program, what is wrong with a refined type's tags. */
function reportProblems(
  ctx: MacroContext,
  { refinement }: RefinementUse,
  param: ts.ParameterDeclaration
): void {
  for (const problem of takeUnreportedProblems(ctx.program, refinement)) {
    ctx.reportWarning(param, `Refined type ${refinement.name}: ${problem}`);
  }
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
 * Is `type` a refined type: does it carry the `Refined` brand property with a
 * single string-literal brand? Read through the checker. The brand string
 * itself is not used to find facts (they come from the declaration).
 */
function isRefinedType(checker: ts.TypeChecker, type: ts.Type, location: ts.Node): boolean {
  // Unions (e.g. an optional `x?: Positive` is `Positive | undefined`) give no
  // fact: the predicate would not hold for the other members.
  const brand = refinedBrandOf(type);
  return (
    brand !== undefined && checker.getTypeOfSymbolAtLocation(brand, location).isStringLiteral()
  );
}
