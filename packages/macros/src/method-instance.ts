/**
 * The instance whose method `extend(x).m()` and `x.m()` call: the one that `summon` gives for the
 * type of `x` (PEP-073, "Finding one"). A `Functor<OptionF>` is for no type of a value: only its
 * import gives a method, which calls that import (extension-imports.ts). The macro, the rewrite of a method, the walks that work
 * out what a call returns and the rules that hide TypeScript's errors all ask here, so none
 * of them can have another answer.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): `findForArguments`, which reads
 * what the sources declare and the live table of the companions that this pass has made.
 */

import * as ts from "typescript";
import type { MacroContext, OfferedMethod, StandaloneExtensionInfo } from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import {
  findForArguments,
  instancesForWhole,
  isOnlyMissing,
  type Failure,
  type ForArguments,
  type Place,
} from "./instance-lookup.js";
import { reportBroughtInParts, reportFailure } from "./instance-messages.js";
import type { ResolvedInstance } from "./instance-resolver.js";
import { declaredReceiverTypes } from "./operator-chain-types.js";
import { isOtherInstance, reportOtherInstance, type PreviousMethod } from "./previous-answers.js";
import type { WantedArgument } from "./type-arguments.js";
import type { TypeclassRef } from "./typeclass-identity.js";
import { getTypeclassesDeclaringMethod } from "./typeclass-index.js";

/** What a call of a method gets: an instance, or an error that says why it can't have one. */
export interface MethodInstance {
  readonly typeclass: TypeclassRef;
  readonly type: ts.Type;
  readonly result: ForArguments;
  /** How near the instance is, or the one that the error is about. */
  readonly place: Place;
}

/**
 * The instance of `typeclass` for a value of type `type` whose method the call `at` is of.
 * Undefined if there is none, which is no error here: `x.m()` can be something else. One that a
 * `@derive` makes too late for the call is there, so nothing else is called: `summon` derives a
 * copy in its place, which goes in 2.0. Reports nothing: that is for {@link methodInstanceReference}.
 */
export function instanceForMethod(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): MethodInstance | undefined {
  const result = lookUpFor(ctx, typeclass, type, at, true);
  const { found, reference, ambiguous, failure } = result;
  const isRefused = failure && (!isOnlyMissing(failure) || isLater(failure));
  if (!found && !reference && !ambiguous && !isRefused) return undefined;
  return { typeclass, type, result, place: found?.instance.place ?? placeOfFailure(failure) };
}

function placeOfFailure(failure: Failure | undefined): Place {
  if (!failure) return 1;
  const { why, steps } = failure;
  const tied = why === "ambiguous" ? failure.candidates[0] : undefined;
  return (steps.length > 0 ? steps[0].by : tied)?.place ?? 1;
}

/**
 * Of what several typeclasses with one method give, the nearest: a `Show` that the file declares
 * itself comes before std's, whose own instances fit nearly every type.
 */
export function nearestOf<T extends { readonly place: Place }>(found: readonly T[]): readonly T[] {
  const nearest = Math.min(...found.map((f) => f.place));
  return found.filter((f) => f.place === nearest);
}

function isLater(failure: Failure): boolean {
  return failure.why === "missing" && !!failure.later;
}

/** {@link instanceForMethod} for the first of the `typeclasses` that has the nearest one. */
export function firstInstanceForMethod(
  ctx: MacroContext,
  typeclasses: readonly TypeclassRef[],
  type: ts.Type,
  at: ts.Node
): MethodInstance | undefined {
  return nearestOf(
    typeclasses.flatMap((typeclass) => instanceForMethod(ctx, typeclass, type, at) ?? [])
  )[0];
}

/** The value whose method is called. */
export interface Receiver {
  readonly type: ts.Type;
  /** Undefined where only its type is known. */
  readonly expression?: ts.Expression;
}

/**
 * The types that a method of the receiver is looked up for, in this order: its type at the call,
 * then the type that it is narrowed from (`Shape`, for `shape` in `if (shape.kind === "circle")`).
 * An operand has the same two.
 */
export function receiverTypes(
  ctx: MacroContext,
  { type, expression }: Receiver
): readonly ts.Type[] {
  if (!expression) return [type];
  const warn = (node: ts.Node, message: string): void => ctx.reportWarning(node, message);
  return [type, ...declaredReceiverTypes(ctx, expression, type, { warn })];
}

/**
 * The error that `summon` gives for the receiver, where none of the `typeclasses` has an instance
 * for it and there is something to say: one is for a union that the receiver's type is only a part
 * of. TypeScript would only say that there is no such method. False if it isn't reported.
 */
export function reportOnlyForWhole(
  ctx: MacroContext,
  typeclasses: readonly TypeclassRef[],
  { type }: Receiver,
  at: ts.Node
): boolean {
  for (const typeclass of typeclasses) {
    const { failure } = lookUpFor(ctx, typeclass, type, at, true);
    if (!failure || !isOnlyForWhole(ctx, typeclass, type, at)) continue;
    reportMissing(ctx, at, { typeclass, type: failure.sought.type }, failure);
    return true;
  }
  return false;
}

/** Is there no instance for `type`, but one for a union that it is a part of? */
export function isOnlyForWhole(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): boolean {
  const { failure } = lookUpFor(ctx, typeclass, type, at, true);
  return (
    !!failure &&
    isOnlyMissing(failure) &&
    instancesForWhole(ctx, failure.sought, at).length > 0
  );
}

/** What `x.m()` calls where an import offers the method. */
export function offeredInstance(
  ctx: MacroContext,
  { typeclasses }: OfferedMethod,
  receiver: Receiver,
  at: ts.Node
): MethodInstance | undefined {
  for (const type of receiverTypes(ctx, receiver)) {
    const found = firstInstanceForMethod(ctx, typeclasses, type, at);
    if (found) return found;
  }
  return undefined;
}

function lookUpFor(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node,
  isQuiet: boolean
): ForArguments {
  const { wanted, types } = askedFor(ctx, type);
  return findForArguments(ctx, typeclass, wanted, types, at, { isQuiet });
}

/** `"a"`, and then `string`, as for an argument of a call with an `= implicit()` parameter. */
function askedFor(ctx: MacroContext, type: ts.Type) {
  const wanted: readonly WantedArgument[] = [{ type, by: "written" }];
  return { wanted, types: [type, ctx.typeChecker.getBaseTypeOfLiteralType(type)] };
}

/** The constant whose method is called: none for one that a function makes, or for an error. */
export function constantOf({ result }: MethodInstance): ResolvedInstance | undefined {
  const resolved = result.found?.instance.resolved ?? result.whole;
  return result.found?.instance.resolved.generic ? undefined : resolved;
}

/** Is there an instance, and not only an error that says why there is none? */
export function hasMethodInstance({ result }: MethodInstance): boolean {
  return !!result.found || !!result.reference;
}

/** The import that offers `method`, if its call at `at` is a call of that import, as it was in 0.5. */
export function isOfferedInstance(
  ctx: MacroContext,
  { qualifier, offers, methodName }: StandaloneExtensionInfo,
  receiver: Receiver,
  at: ts.Node,
  /** The typeclasses whose methods the file has without an import of an instance. */
  active: { has(typeclass: TypeclassRef): boolean }
): boolean {
  if (!offers) return false;
  const instance = offeredInstance(ctx, offers, receiver, at);
  const constant = instance && constantOf(instance);
  if (!constant || constant.source !== "explicit-import" || constant.localName !== qualifier) {
    return false;
  }
  // remove-in 0.7.0: the rest, with TS9054, which the expansion reports for one that isn't written
  const { typeclass, result } = instance;
  const { wanted } = askedFor(ctx, instance.type);
  const method = previousMethod(ctx, methodName, receiver.type, offers, active);
  return !isOtherInstance(ctx, at, { typeclass, wanted, isWidened: true, method }, result);
}

// remove-in 0.7.0: this, with TS9054
/** What 0.5 did for `x.m()`: it called an import with a long tag, or looked where the syntax is active. */
export function previousMethod(
  ctx: MacroContext,
  methodName: string,
  type: ts.Type,
  offers: OfferedMethod | undefined,
  active: { has(typeclass: TypeclassRef): boolean }
): PreviousMethod {
  const typeclasses = getTypeclassesDeclaringMethod(ctx.program, methodName)
    .map((c) => c.typeclass)
    .filter((tc) => active.has(tc));
  return { text: `${methodName}()`, typeclasses, type, imported: offers?.imported };
}

/**
 * The code for `instance`, with the warnings that `summon` gives for it. Undefined if it can't be
 * had, after the error that `summon` gives.
 */
export function methodInstanceReference(
  ctx: MacroContext,
  { typeclass, type, result: asked }: MethodInstance,
  at: ts.CallExpression,
  /** What it was in 0.5. */
  previous: PreviousMethod
): ts.Expression | undefined {
  const result = asked.ambiguous ? lookUpFor(ctx, typeclass, type, at, false) : asked;
  if (result.ambiguous) return undefined;
  const { found, failure } = result;
  const known = found ? reportBroughtInParts(ctx, at, found, result.without) : [];
  // remove-in 0.7.0: this call, with TS9054
  reportChange(ctx, { typeclass, type }, at, result, known, previous);
  if (result.reference) return result.reference();
  if (found) return buildFound(ctx, found, { at, within: at });
  reportMissing(ctx, at, { typeclass, type }, failure!);
  return undefined;
}

// remove-in 0.7.0: this, with TS9054
function reportChange(
  ctx: MacroContext,
  { typeclass, type }: Pick<MethodInstance, "typeclass" | "type">,
  at: ts.Node,
  result: ForArguments,
  known: ReturnType<typeof reportBroughtInParts>,
  method: PreviousMethod
): void {
  const { wanted } = askedFor(ctx, type);
  const again = (): ForArguments => lookUpFor(ctx, typeclass, type, at, true);
  reportOtherInstance(ctx, at, {
    typeclass,
    wanted,
    result,
    known,
    again,
    isWidened: true,
    method,
  });
}

function reportMissing(
  ctx: MacroContext,
  at: ts.Node,
  asked: { readonly typeclass: TypeclassRef; readonly type: ts.Type },
  failure: Failure
): void {
  // Not an import: auto-derive.ts imports typeclass.ts, which imports this file.
  const { tryDeriveForFix } = require("./auto-derive.js") as typeof import("./auto-derive.js");
  reportFailure(ctx, at, asked, failure, (tc) => tryDeriveForFix(ctx, tc));
}

// Built-in container/global types whose native methods (map/filter/then/...) must
// never be hijacked by typeclass instance-method sugar -- rewriting `arr.map(fn)`
// into a typeclass call is always wrong; native usage stays a plain method call.
// Names of GLOBAL types: see isBuiltinMethodReceiver for how a type is compared.
const BUILTIN_METHOD_RECEIVER_NAMES: ReadonlySet<string> = new Set([
  "Array",
  "ReadonlyArray",
  "Promise",
  "Map",
  "ReadonlyMap",
  "Set",
  "ReadonlySet",
  "WeakMap",
  "WeakSet",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Date",
  "RegExp",
  "Iterator",
  "AsyncIterator",
  "Generator",
  "AsyncGenerator",
]);

/**
 * Is `type` one of the built-in container types above? The name only counts
 * for a symbol of the global scope, so a user module's own `Generator` is not
 * one. Nor is a user's alias for one (`type Ids = number[]`): an instance
 * written for the alias is meant for its method syntax.
 */
export function isBuiltinMethodReceiver(type: ts.Type): boolean {
  const symbol = type.aliasSymbol ? undefined : type.getSymbol();
  if (!symbol || !BUILTIN_METHOD_RECEIVER_NAMES.has(symbol.name)) return false;
  return (symbol.declarations ?? []).some(
    ({ parent }) =>
      (ts.isSourceFile(parent) && !ts.isExternalModule(parent)) ||
      (ts.isModuleBlock(parent) && (parent.parent.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
  );
}
