/**
 * The instance whose method `extend(x).m()` and `x.m()` call: the one that `summon` gives for the
 * type of `x` (PEP-073, "Finding one"). A `Functor<OptionF>` is for no type of a value: only its
 * import gives a method, which calls that import (extension-imports.ts). The macro, the rewrite of
 * a method, the walks that work out what a call returns and the rules that hide TypeScript's
 * errors all ask here, so none of them can have another answer.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): `findForArguments`, which reads
 * what the sources declare and the live table of the companions that this pass has made.
 */

import * as ts from "typescript";
import {
  sameTypeclassRef,
  TypeclassRefSet,
  type MacroContext,
  type OfferedMethod,
} from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import {
  bestOf,
  findForArguments,
  fittingFor,
  foundText,
  instancesForWhole,
  isOnlyMissing,
  matchOf,
  type Failure,
  type ForArguments,
  type Match,
  type PlacedInstance,
} from "./instance-lookup.js";
import { listed, reportBroughtInParts, reportFailure } from "./instance-messages.js";
import type { ResolvedInstance } from "./instance-resolver.js";
import { declaredReceiverTypes } from "./operator-chain-types.js";
import { reportOtherInstance, type PreviousMethod } from "./previous-answers.js";
import type { WantedArgument } from "./type-arguments.js";
import { typeclassCacheKey, type TypeclassRef } from "./typeclass-identity.js";
import { getMethodCandidates, getTypeclassesDeclaringMethod } from "./typeclass-index.js";

/** What a call of a method gets: an instance, or an error that says why it can't have one. */
export interface MethodInstance {
  readonly typeclass: TypeclassRef;
  readonly type: ts.Type;
  readonly result: ForArguments;
  /** How well the instance fits, or the one that the error is about. None is known by its type here. */
  readonly match: Match | undefined;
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
  return { typeclass, type, result, match: matchOfResult(ctx, result) };
}

function matchOfResult(ctx: MacroContext, { found, failure }: ForArguments): Match | undefined {
  if (found) return matchOf(ctx, found);
  if (!failure) return undefined;
  const [step] = failure.steps;
  const sought = step?.sought ?? failure.sought;
  const instance = step?.by ?? instanceOf(failure);
  return instance && matchOf(ctx, fittingFor(ctx, sought, instance) ?? { instance, fit: 3 });
}

/** The instance that `failure` is about. */
function instanceOf(failure: Failure): PlacedInstance | undefined {
  switch (failure.why) {
    case "ambiguous":
      return failure.candidates[0];
    case "early":
      return failure.by;
    case "missing":
      return failure.later;
    default:
      return undefined;
  }
}

/** What one of several typeclasses gives for the method. */
type FromTypeclass = Pick<MethodInstance, "typeclass" | "match"> &
  Partial<Pick<MethodInstance, "result">>;

/**
 * Which of `all` the call of `method` is of, where several typeclasses have a method of that name:
 * the best match, then the nearest, as for the instances of one typeclass ({@link bestOf}). Several
 * where that doesn't settle it, which is an error.
 */
export function bestMethods<T extends FromTypeclass>(
  ctx: MacroContext,
  all: readonly T[],
  method: string
): readonly T[] {
  const fitting = all.filter((one) => one.match);
  if (fitting.length > 0) {
    const best = bestOf(fitting, matchAmongTypeclasses);
    return best.length > 1 ? withoutOverrides(ctx, best, method) : best;
  }
  // Instances that only a tag says the type of. Of errors about no instance, one is enough.
  const loose = all.filter(({ result }) => result && hasMethodInstance({ result }));
  return loose.length > 0 ? loose : all.slice(0, 1);
}

/** The `Eq` and the `Ord` that a type derives stand for its one declaration: they are two instances here. */
function matchAmongTypeclasses({ typeclass, match }: FromTypeclass): Match {
  const { identity } = match!;
  const isDerived =
    typeof identity === "object" &&
    (ts.isClassLike(identity) ||
      ts.isInterfaceDeclaration(identity) ||
      ts.isTypeAliasDeclaration(identity) ||
      ts.isEnumDeclaration(identity));
  return isDerived ? { ...match!, identity: typeclassCacheKey(typeclass) } : match!;
}

/**
 * A member that overrides an inherited one is the inherited method: the `combine` of a `Monoid`,
 * which extends `Semigroup`. So of `tied`, the instance of the typeclass that declares it first is
 * called, if all the others extend that one. By the declarations, not by a name.
 */
function withoutOverrides<T extends FromTypeclass>(
  ctx: MacroContext,
  tied: readonly T[],
  method: string
): readonly T[] {
  const bases = new Map(tied.map((one) => [one, basesWith(ctx, one.typeclass, method)]));
  const first = tied.find(
    (one) =>
      bases.get(one)!.length === 0 &&
      tied.every(
        (other) =>
          other === one || bases.get(other)!.some((base) => sameTypeclassRef(base, one.typeclass))
      )
  );
  return first ? [first] : tied;
}

/** What `typeclass` extends for the same type (`Monoid<A> extends Semigroup<A>`) and has `method` from. */
function basesWith(ctx: MacroContext, { symbol }: TypeclassRef, method: string): TypeclassRef[] {
  const { typeChecker: checker } = ctx;
  if (!symbol) return [];
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  if (!type.isClassOrInterface()) return [];
  return checker.getBaseTypes(type).flatMap((base) => {
    const [own] = checker.getTypeArguments(base as ts.TypeReference);
    if (!own || own !== type.typeParameters?.[0] || !base.getProperty(method)) return [];
    const typeclass = { name: base.symbol.name, symbol: base.symbol };
    return [typeclass, ...basesWith(ctx, typeclass, method)];
  });
}

function isLater(failure: Failure): boolean {
  return failure.why === "missing" && !!failure.later;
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
    const failure = failureForPart(ctx, typeclass, type, at);
    if (!failure) continue;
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
  return failureForPart(ctx, typeclass, type, at) !== undefined;
}

/** That error: about `string` for an instance for `string | number`, about `"a"` for `"a" | "b"`. */
function failureForPart(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): Failure | undefined {
  const { failure } = lookUpFor(ctx, typeclass, type, at, true);
  if (!failure || !isOnlyMissing(failure)) return undefined;
  return [...askedFor(ctx, type).types]
    .reverse()
    .map((part) => ({ ...failure, sought: { ...failure.sought, type: part } }))
    .find(({ sought }) => instancesForWhole(ctx, sought, at).length > 0);
}

/** The typeclasses that have the method of a call. */
export interface MethodTypeclasses {
  readonly typeclasses: readonly TypeclassRef[];
  /** Those that only inherit it: for a type with an `Ord` and no `Eq`. */
  readonly inheriting?: readonly TypeclassRef[];
}

/**
 * The typeclasses whose `method` a call `x.m()` can be of: what the file's imports offer, and what
 * is `active` in it. A method that is only active is never one of an array, a `Map` and the like.
 */
export function typeclassesOfMethod(
  ctx: MacroContext,
  method: string,
  type: ts.Type,
  offers: OfferedMethod | undefined,
  active: Iterable<TypeclassRef>
): MethodTypeclasses {
  const own = isBuiltinMethodReceiver(type) ? [] : getMethodCandidates(ctx.program, active, method);
  const all = [...(offers?.typeclasses ?? []), ...own.map((c) => c.typeclass)];
  return { typeclasses: [...new TypeclassRefSet(all)], inheriting: offers?.inheriting };
}

/**
 * What the call `at` of `method` on the receiver gets of the `typeclasses`: nothing, one, or
 * several that fit equally well ({@link bestMethods}). Reports nothing.
 */
export function instancesForMethod(
  ctx: MacroContext,
  { typeclasses, inheriting = [] }: MethodTypeclasses,
  receiver: Receiver,
  method: string,
  at: ts.Node
): readonly MethodInstance[] {
  for (const type of receiverTypes(ctx, receiver)) {
    for (const some of [typeclasses, inheriting]) {
      const all = some.flatMap((typeclass) => instanceForMethod(ctx, typeclass, type, at) ?? []);
      if (all.length > 0) return bestMethods(ctx, all, method);
    }
  }
  return [];
}

/** The error for a call of `method` that several instances fit equally well, with how to choose one. */
export function reportAmbiguousMethod(
  ctx: MacroContext,
  at: ts.Node,
  method: string,
  type: ts.Type,
  /** By the typeclass, how to write the instance, if it can be written. */
  tied: readonly { readonly typeclass: TypeclassRef; readonly name: string | undefined }[],
  /** `extend` looks at every typeclass of the program, whatever the file imports. */
  isExtend: boolean
): void {
  const { typeChecker: checker } = ctx;
  const typeText = checker.typeToString(checker.getBaseTypeOfLiteralType(type));
  const typeclasses = listed([...new Set(tied.map((t) => t.typeclass.name))]);
  const calls = tied.flatMap(({ name }) => (name ? [`${name}.${method}(...)`] : []));
  const last = isExtend ? [] : ["import only one of them"];
  const ways = [...(calls.length > 0 ? [calls.join(" or ")] : []), ...last];
  ctx.reportError(
    at,
    `Ambiguous method '${method}' for type '${typeText}': the instances ` +
      `of ${typeclasses} fit equally well. Call the one that you mean: ${ways.join(", or ")}.`
  );
}

/** How to write the instance: `eqMoney`, `Money.Eq` or `eqSet(eqMoney)`. */
export function writtenInstance({ result }: MethodInstance): string | undefined {
  const { found, whole } = result;
  return found ? foundText(found) : (whole?.localName ?? whole?.exportName);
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
export function hasMethodInstance({ result }: Pick<MethodInstance, "result">): boolean {
  return !!result.found || !!result.reference;
}

/**
 * The constant that the call `at` of `method` is of. Undefined for an instance that a function
 * makes, and for an error.
 */
export function constantForMethod(
  ctx: MacroContext,
  typeclasses: MethodTypeclasses,
  receiver: Receiver,
  method: string,
  at: ts.Node
): ResolvedInstance | undefined {
  const [instance, another] = instancesForMethod(ctx, typeclasses, receiver, method, at);
  return instance && !another ? constantOf(instance) : undefined;
}

// remove-in 0.7.0: this, with TS9054
/** TS9054 at `at`, for a call of `method` that is written with its {@link constantForMethod}. */
export function reportMethodChange(
  ctx: MacroContext,
  typeclasses: MethodTypeclasses,
  receiver: Receiver,
  method: string,
  at: ts.Node,
  previous: PreviousMethod
): void {
  const [instance] = instancesForMethod(ctx, typeclasses, receiver, method, at);
  if (instance) reportChange(ctx, instance, at, instance.result, [], previous);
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
