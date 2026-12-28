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
import { isTypeDeclaration } from "./type-declarations.js";
import { EXACT, typesToTry } from "./type-matching.js";
import type { AskingContext } from "./instance-resolver.js";
import {
  isSyntheticNode,
  sameTypeclassRef,
  TypeclassRefSet,
  type MacroContext,
  type OfferedMethod,
} from "@typesugar/core";
import {
  calledExtension,
  declaresMethod,
  hasSeveralExtensionsNamed,
  mayHaveMethod,
  type ExtensionImportEnv,
} from "./extension-imports.js";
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
import { listed, reportFailure } from "./instance-messages.js";
import { isExportedToFile, type ResolvedInstance } from "./instance-resolver.js";
import { useInstance, type InstanceUse, type MethodBefore } from "./instance-use.js";
import { declaredReceiverTypes } from "./operator-chain-types.js";
// remove-in 0.7.0: this, with TS9054
import { derivedTypeclassesAt } from "./derived-values.js";
import { mayNameInstance, tryExtractInstanceFromSource } from "./instance-extraction.js";
import { chainStart, partsOf, reportOtherMethod, type MethodNow } from "./previous-answers.js";
import { activatedCandidates, activatedMethodTypeclasses } from "./syntax-activation.js";
import { derivationForFix } from "./auto-derive.js";
import type { WantedArgument } from "./type-arguments.js";
import { typeclassCacheKey, type TypeclassRef } from "./typeclass-identity.js";
import { getTypeclassesDeclaringMethod } from "./typeclass-index.js";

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
 * `@derive` makes too late for the call, or that this file can't name, is there, so nothing else is
 * called: `summon` derives a copy in its place, which goes in 2.0. Reports nothing: that is for
 * {@link methodInstanceReference}.
 */
export function instanceForMethod(
  ctx: AskingContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): MethodInstance | undefined {
  const result = lookUpFor(ctx, typeclass, type, at);
  if (result.kind === "none" && isOnlyMissing(result.failure) && !instanceOf(result.failure)) {
    return undefined;
  }
  return { typeclass, type, result, match: matchOfResult(ctx, result) };
}

function matchOfResult(ctx: AskingContext, result: ForArguments): Match | undefined {
  if (result.kind === "found") return matchOf(ctx, result.found);
  if (result.kind !== "none") return undefined;
  const { failure } = result;
  const [step] = failure.steps;
  const sought = step?.sought ?? failure.sought;
  const instance = step?.by ?? instanceOf(failure);
  return instance && matchOf(ctx, fittingFor(ctx, sought, instance) ?? { instance, fit: EXACT });
}

/** The instance that `failure` is about. */
function instanceOf(failure: Failure): PlacedInstance | undefined {
  switch (failure.why) {
    case "ambiguous":
      return failure.candidates[0];
    case "early":
      return failure.by;
    case "missing":
      return failure.later ?? failure.outOfReach;
    default:
      return undefined;
  }
}

/**
 * Which of `all` the call of `method` is of, where several typeclasses have a method of that name:
 * the best match, then the nearest, as for the instances of one typeclass ({@link bestOf}). Several
 * where that doesn't settle it, which is an error.
 */
function bestMethods(
  ctx: AskingContext,
  all: readonly MethodInstance[],
  method: string
): readonly MethodInstance[] {
  const fitting = all.filter((one) => one.match);
  if (fitting.length > 0) {
    const best = bestOf(fitting, matchAmongTypeclasses);
    return best.length > 1 ? withoutOverrides(ctx, withoutOutOfReach(ctx, best), method) : best;
  }
  // Instances that only a tag says the type of. Of errors about no instance, one is enough.
  const loose = all.filter(hasMethodInstance);
  return loose.length > 0 ? loose : all.slice(0, 1);
}

/** The `Eq` and the `Ord` that a type derives stand for its one declaration: they are two instances here. */
function matchAmongTypeclasses({ typeclass, match }: MethodInstance): Match {
  const { identity } = match!;
  const isDerived = typeof identity === "object" && isTypeDeclaration(identity);
  return isDerived ? { ...match!, identity: typeclassCacheKey(typeclass) } : match!;
}

/**
 * In place 4, the package of a typeclass that a module of the file's imports exports is nearer than
 * one that is in the program for another file: what a method is doesn't depend on that file.
 * `extend(x).m()` asks all the typeclasses of the program. `x.m()` asks those whose syntax or
 * instance the file imports, so it seldom asks one that the file can't reach.
 */
function withoutOutOfReach(
  ctx: AskingContext,
  tied: readonly MethodInstance[]
): readonly MethodInstance[] {
  if (tied[0].match!.place !== 4) return tied;
  const inReach = tied.filter(({ typeclass }) => isExportedToFile(ctx, typeclass));
  return inReach.length > 0 ? inReach : tied;
}

/**
 * A member that overrides an inherited one is the inherited method: the `combine` of a `Monoid`,
 * which extends `Semigroup`. So of `tied`, the instance of the typeclass that declares it first is
 * called, if all the others extend that one. By the declarations, not by a name.
 */
function withoutOverrides(
  ctx: AskingContext,
  tied: readonly MethodInstance[],
  method: string
): readonly MethodInstance[] {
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
function basesWith(ctx: AskingContext, { symbol }: TypeclassRef, method: string): TypeclassRef[] {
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

/** Is there no instance, and not two, or one that can't be used here? */
function isNone({ result }: MethodInstance): boolean {
  return result.kind === "none" && !instanceOf(result.failure);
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
function receiverTypes(ctx: AskingContext, { type, expression }: Receiver): readonly ts.Type[] {
  const asked = withoutThis(ctx.typeChecker, type);
  if (!expression) return [asked];
  const warn = (node: ts.Node, message: string): void => ctx.reportWarning(node, message);
  return [asked, ...declaredReceiverTypes(ctx, expression, type, { warn })];
}

/**
 * `Money`, for `this` in the class `Money`: TypeScript has a type parameter for it, which no
 * instance is for. Any other type as it is.
 */
function withoutThis(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const { Class } = ts.SymbolFlags;
  const isThis =
    !!(type.flags & ts.TypeFlags.TypeParameter) && !!((type.getSymbol()?.flags ?? 0) & Class);
  return (isThis && checker.getBaseConstraintOfType(type)) || type;
}

/** A type to look the method's instance up for. */
export interface ReceiverView {
  readonly type: ts.Type;
  /** The receiver only names the type, and is not passed as an argument. */
  readonly isStatic: boolean;
}

/**
 * What `receiver.method()` can be a call on, in order. An ordinary value: its own type, then the
 * one that it is narrowed from. A class, or the companion namespace of an interface or type alias
 * (`User.fromJson(json)`): the instance type, whose instance the call goes to without the receiver.
 * The same value under another name (`const U = User`, a parameter): an instance declared for the
 * value's own type (`@impl Members<typeof User>`), then the instance type. An import that `offers`
 * the method does so for the value.
 */
export function receiverViews(
  ctx: AskingContext,
  receiver: Receiver,
  offers?: OfferedMethod
): readonly ReceiverView[] {
  const checker = ctx.typeChecker;
  const { type: receiverType, expression } = receiver;
  let named: ts.Symbol | undefined;
  if (
    expression &&
    (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)) &&
    !isSyntheticNode(expression)
  ) {
    named = checker.getSymbolAtLocation(expression);
    if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
  }
  if (named && hasInstanceSide(named)) {
    const instance = { type: checker.getDeclaredTypeOfSymbol(named), isStatic: true };
    return offers ? [{ type: receiverType, isStatic: false }, instance] : [instance];
  }

  const [own, ...declared] = receiverTypes(ctx, receiver).map(
    (type): ReceiverView => ({ type, isStatic: false })
  );
  const sym = receiverType.getSymbol();
  // Dropping the receiver must not drop work it does (`load().fromJson(json)`).
  return sym &&
    expression &&
    hasInstanceSide(sym) &&
    isTypeValue(checker, receiverType) &&
    isPlainReference(expression)
    ? [own, { type: checker.getDeclaredTypeOfSymbol(sym), isStatic: true }]
    : [own, ...declared];
}

/** Does `sym` declare a class, or an interface or type alias merged with a companion namespace? */
function hasInstanceSide(sym: ts.Symbol): boolean {
  const { Class, Interface, TypeAlias, ValueModule } = ts.SymbolFlags;
  return (
    (sym.flags & Class) !== 0 ||
    ((sym.flags & (Interface | TypeAlias)) !== 0 && (sym.flags & ValueModule) !== 0)
  );
}

/**
 * Is `type` the type of a type's VALUE side: a class constructor, an enum
 * object, or the companion namespace merged with an interface or type alias?
 */
function isTypeValue(checker: ts.TypeChecker, type: ts.Type): boolean {
  const sym = type.getSymbol();
  return (
    sym !== undefined &&
    (hasInstanceSide(sym) || (sym.flags & ts.SymbolFlags.Enum) !== 0) &&
    checker.getTypeOfSymbol(sym) === type
  );
}

/** An expression that only names a value. */
function isPlainReference(e: ts.Expression): boolean {
  return (
    ts.isIdentifier(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    e.kind === ts.SyntaxKind.SuperKeyword ||
    (ts.isPropertyAccessExpression(e) && isPlainReference(e.expression))
  );
}

/**
 * The error that `summon` gives for the receiver, where none of the `typeclasses` has an instance
 * for it and there is something to say: one is for a union that the receiver's type is only a part
 * of. TypeScript would only say that there is no such method. False if it isn't reported.
 */
export function reportOnlyForWhole(
  ctx: MacroContext,
  typeclasses: readonly TypeclassRef[],
  type: ts.Type,
  at: ts.Node
): boolean {
  for (const typeclass of typeclasses) {
    const failure = failureForPart(ctx, typeclass, type, at);
    if (!failure) continue;
    const asked = { typeclass, type: failure.sought.type };
    reportFailure(ctx, at, asked, failure, derivationForFix(ctx));
    return true;
  }
  return false;
}

/** That error: about `string` for an instance for `string | number`, about `"a"` for `"a" | "b"`. */
function failureForPart(
  ctx: AskingContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): Failure | undefined {
  const result = lookUpFor(ctx, typeclass, type, at);
  if (result.kind !== "none" || !isOnlyMissing(result.failure)) return undefined;
  const { failure } = result;
  return [...askedFor(ctx, type).types]
    .reverse()
    .map((part) => ({ ...failure, sought: { ...failure.sought, type: part } }))
    .find(({ sought }) => instancesForWhole(ctx, sought, at).length > 0);
}

/** A call of a method: `x.m()`, or `extend(x).m()`. */
export interface MethodUse {
  readonly method: string;
  readonly receiver: Receiver;
  readonly at: ts.Node;
  /** What the file's imports offer. */
  readonly offers?: OfferedMethod;
  /** `extend` asks every typeclass of the program, whatever the file imports. */
  readonly isExtend?: boolean;
  // remove-in 0.7.0: this, with TS9054
  /** How many arguments the instance's method gets. Undefined where that isn't known. */
  readonly argumentCount?: number;
  /** The types that the call can be for, where the receiver is a class: `User`, of `User.fromJson()`. */
  readonly types?: readonly ts.Type[];
}

/**
 * The typeclasses whose method the call can be of, for a receiver of type `type`: what the file's
 * imports offer, and what is active in it. After them those that only inherit the method, for a
 * type with an `Ord` and no `Eq`. A method that is only active is never one of an array, a `Map`
 * and the like.
 */
function typeclassesOfMethod(
  { program, sourceFile }: AskingContext,
  { method, offers, isExtend }: Pick<MethodUse, "method" | "offers" | "isExtend">,
  type: ts.Type
): readonly (readonly TypeclassRef[])[] {
  if (isExtend) return [getTypeclassesDeclaringMethod(program, method).map((c) => c.typeclass)];
  const active = isBuiltinMethodReceiver(type)
    ? []
    : activatedCandidates({ program, sourceFile }, method);
  const all = [...(offers?.typeclasses ?? []), ...active.map((c) => c.typeclass)];
  return [[...new TypeclassRefSet(all)], offers?.inheriting ?? []];
}

/** All of them, for the `types` that the receiver is looked at with. */
export function typeclassesOfMethodFor(
  ctx: AskingContext,
  use: Pick<MethodUse, "method" | "offers" | "isExtend">,
  types: readonly ts.Type[]
): readonly TypeclassRef[] {
  return [...new TypeclassRefSet(types.flatMap((t) => typeclassesOfMethod(ctx, use, t).flat()))];
}

/**
 * What the call gets of the instances that `summon` finds: those for the first of the `views` of the
 * receiver that has any. Several if they fit equally well ({@link bestMethods}). The one place that
 * says which typeclasses are asked, for which types and in which order. Nothing, and no error, where
 * one can't be made and the value may have the method itself. Reports nothing.
 */
export function firstForMethod<V extends { readonly type: ts.Type }>(
  ctx: AskingContext,
  use: MethodUse,
  views: readonly V[]
): { readonly view: V; readonly instances: readonly MethodInstance[] } | undefined {
  const { method, receiver, at } = use;
  for (const view of views) {
    for (const typeclasses of typeclassesOfMethod(ctx, use, view.type)) {
      const all = typeclasses
        .flatMap((typeclass) => instanceForMethod(ctx, typeclass, view.type, at) ?? [])
        .filter((one) => !isNone(one) || !mayHaveMethod(ctx.typeChecker, receiver.type, method));
      if (all.length > 0) return { view, instances: bestMethods(ctx, all, method) };
    }
  }
  return undefined;
}

/** {@link firstForMethod}, for the types of the receiver: nothing, one, or several. */
export function instancesForMethod(ctx: AskingContext, use: MethodUse): readonly MethodInstance[] {
  const views = (use.types ?? receiverTypes(ctx, use.receiver)).map((type) => ({ type }));
  return firstForMethod(ctx, use, views)?.instances ?? [];
}

/** Does typesugar write the call, or report why it can't? Then TypeScript's TS2339 is wrong. */
export function isInstanceCall(ctx: AskingContext, use: MethodUse): boolean {
  const views = receiverViews(ctx, use.receiver, use.offers);
  if (firstForMethod(ctx, use, views)) return true;
  if (mayHaveMethod(ctx.typeChecker, use.receiver.type, use.method)) return false;
  const types = views.map((view) => view.type);
  const typeclasses = typeclassesOfMethodFor(ctx, use, types);
  // The error of reportOnlyForWhole.
  return typeclasses.some((tc) => !!failureForPart(ctx, tc, use.receiver.type, use.at));
}

/** The error for a call of `method` that several instances fit equally well, with how to choose one. */
export function reportAmbiguousMethod(
  ctx: MacroContext,
  at: ts.Node,
  method: string,
  type: ts.Type,
  /** By the typeclass, how to write the instance, if it can be written. */
  tied: readonly { readonly typeclass: TypeclassRef; readonly name: string | undefined }[],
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
  if (result.kind === "found") return foundText(result.found);
  return result.kind === "whole"
    ? (result.resolved.localName ?? result.resolved.exportName)
    : undefined;
}

function lookUpFor(
  ctx: AskingContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): ForArguments {
  const { wanted, types } = askedFor(ctx, type);
  return findForArguments(ctx, typeclass, wanted, types, at);
}

/** `"a"`, and then `string`, as for an argument of a call with an `= implicit()` parameter. */
function askedFor(ctx: AskingContext, type: ts.Type) {
  const wanted: readonly WantedArgument[] = [{ type, by: "written" }];
  return { wanted, types: typesToTry(ctx.typeChecker, type) };
}

/** The constant whose method is called: none for one that a function makes, or for an error. */
export function constantOf({ result }: MethodInstance): ResolvedInstance | undefined {
  if (result.kind === "whole") return result.resolved;
  const resolved = result.kind === "found" ? result.found.instance.resolved : undefined;
  return resolved?.generic ? undefined : resolved;
}

/** Is there an instance, and not only an error that says why there is none? */
export function hasMethodInstance({ result }: Pick<MethodInstance, "result">): boolean {
  return result.kind === "found" || result.kind === "whole";
}

/** The constant that the call is of. Undefined for an instance that a function makes, and for an error. */
export function constantForMethod(
  ctx: AskingContext,
  use: MethodUse
): ResolvedInstance | undefined {
  const [instance, another] = instancesForMethod(ctx, use);
  return instance && !another ? constantOf(instance) : undefined;
}

// remove-in 0.7.0: this, with TS9054
/**
 * TS9054 for the call of a method that gets `now`, or no instance, if 0.5 called something else.
 * Without an instance it is a call of an extension, of the value's own method, or an error.
 * `left` is what `extend(x)?.m()` goes on as if nothing is for the whole of `x`: `x?.m()`, which looks
 * for an instance again. {@link methodInstanceReference} reports it itself.
 */
export function reportMethodChange(
  ctx: MacroContext,
  use: MethodUse,
  now: MethodNow | undefined,
  left?: MethodUse
): void {
  const instead = (): MethodNow => {
    const { method, receiver, at, argumentCount } = left ?? use;
    // What `extend(x)` is for has to be known.
    if (use.isExtend && receiver.type.flags & ts.TypeFlags.Any) return "error";
    const extension = calledExtension(importsOf(ctx), at, method, receiver.type, argumentCount);
    if (extension === "ambiguous") return "error";
    if (extension) return { extension };
    const [instance] = left ? instancesForMethod(ctx, left) : [];
    if (instance) return instance;
    // `extend(x)` of an `x` that may be `undefined` is an error (`reportNothingExtends`).
    const { type } = use.receiver;
    if (use.isExtend && ctx.typeChecker.getNonNullableType(type) !== type) return "error";
    return mayHaveMethod(ctx.typeChecker, receiver.type, method) ? "own" : "error";
  };
  reportOtherMethod(ctx, use.at, methodBefore(ctx, use), now ?? instead());
}

// remove-in 0.7.0: this, with TS9054
/** The same for a call of an extension, by now `label(row)` or `format.label(row)`. */
export function reportExtensionCall(ctx: MacroContext, use: MethodUse): void {
  const { method, receiver } = use;
  // Else 0.5 had nothing other to call.
  if (
    getTypeclassesDeclaringMethod(ctx.program, method).length > 0 ||
    hasSeveralExtensionsNamed(importsOf(ctx), method) ||
    mayHaveMethod(ctx.typeChecker, receiver.type, method)
  ) {
    reportMethodChange(ctx, use, undefined);
  }
}

// remove-in 0.7.0: this, with TS9054
function importsOf(ctx: MacroContext): ExtensionImportEnv {
  const { program, sourceFile, typeChecker: checker } = ctx;
  return { checker, program, sourceFile, warn: (node, text) => ctx.reportWarning(node, text) };
}

// remove-in 0.7.0: this, with TS9054
/**
 * What 0.5 went by for the call. It didn't look for the type that a value is narrowed from, and
 * the type of `it` in `it?.label()` had its `null` and `undefined`. For `extend("a")` it was `string`
 * first.
 */
function methodBefore(ctx: MacroContext, use: MethodUse): MethodBefore {
  const { method, receiver, argumentCount } = use;
  // No instance was for a class itself: `extend(User).m()` went on as `User.m()`.
  const isExtend = !!use.isExtend && !use.types;
  const { program, sourceFile, typeChecker: checker } = ctx;
  const active = activatedMethodTypeclasses(program, sourceFile);
  const chain = receiver.expression && chainStart(checker, receiver.expression);
  const startType = chain && checker.getTypeAtLocation(chain.start);
  const isMaybe = !!startType && checker.getNonNullableType(startType) !== startType;
  const isLaterInChain = isMaybe && !chain.isValue;
  const missing = isLaterInChain ? ts.TypeFlags.Undefined : nullishFlags(startType);
  const asBefore = (type: ts.Type): ts.Type =>
    isMaybe ? checker.getNullableType(type, missing) : type;
  const asked = asBefore(receiver.type);
  const before = { ...importsOf(ctx), isBefore: true, isLaterInChain };
  const extension = calledExtension(before, use.at, method, asked, argumentCount);
  const type = withoutThis(checker, receiver.type);
  const written = isExtend
    ? [...new Set([checker.getBaseTypeOfLiteralType(type), type])]
    : (use.types ?? [type]);
  // For `this`, it found no constant, and what the class derives only after an extension.
  const isThis = type !== receiver.type;
  const isExtensionFirst = isThis && !!extension;
  const derived = isThis ? typeclassesDerivedBy(ctx, type) : undefined;
  return {
    method,
    receiver,
    isExtend,
    argumentCount,
    typeclasses: getTypeclassesDeclaringMethod(program, method)
      .map((c) => c.typeclass)
      .filter(
        (tc) => (isExtend || active.has(tc)) && !isExtensionFirst && (!derived || derived.has(tc))
      ),
    types: written
      .filter(
        (t) => !(t.flags & ts.TypeFlags.TypeParameter) && (isExtend || !isBuiltinMethodReceiver(t))
      )
      .map(asBefore),
    // It took a member of type `any` or `Function` for no method, so an extension came first.
    isOwn:
      (!isExtend && !isMaybe && !extension && declaresMethod(checker, receiver.type, method)) ||
      wasInlined(ctx, receiver.expression, method),
    extension,
    again: () => instancesForMethod(ctx, use),
  };
}

// remove-in 0.7.0: this, with TS9054
function typeclassesDerivedBy(ctx: MacroContext, type: ts.Type): TypeclassRefSet {
  const { program, typeChecker: checker } = ctx;
  const declarations = type.getSymbol()?.declarations ?? [];
  const derived = declarations.flatMap((d) => derivedTypeclassesAt(checker, d, program));
  return new TypeclassRefSet(derived.map(({ typeclass }) => typeclass));
}

// remove-in 0.7.0: this, with TS9054
/**
 * Did 0.5.0 put the body of the value's own `method` here? It took a constant with a type like
 * `Record<string, any>` for an instance, whose type is written the same way (`Eq<Point>`).
 */
function wasInlined(ctx: MacroContext, value: ts.Expression | undefined, method: string): boolean {
  if (!value || !ts.isIdentifier(value) || isSyntheticNode(value)) return false;
  if (!mayNameInstance(value)) return false;
  return !!tryExtractInstanceFromSource(ctx, value)?.methods.has(method);
}

// remove-in 0.7.0: this, with TS9054
/** Which of `null` and `undefined` are in `type`. */
function nullishFlags(type: ts.Type | undefined): ts.TypeFlags {
  const flags = (type ? partsOf(type) : []).reduce((all, part) => all | part.flags, 0);
  return flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined);
}

/**
 * The code for `instance`, with the warnings that `summon` gives for it. Undefined if it can't be
 * had, after the error that `summon` gives.
 */
export function methodInstanceReference(
  ctx: MacroContext,
  { typeclass, type, result }: MethodInstance,
  use: MethodUse
): ts.Expression | undefined {
  const { at } = use;
  const used = useInstance(ctx, at, {
    ...asUse(ctx, typeclass, type, at),
    result,
    derive: derivationForFix(ctx),
    // remove-in 0.7.0: this, with TS9054
    before: { method: methodBefore(ctx, use) },
  });
  return used && "expression" in used ? used.expression : undefined;
}

/** What a method asks for, as `summon` would. */
function asUse(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): Pick<InstanceUse, "typeclass" | "wanted" | "again"> {
  const again = (): ForArguments => lookUpFor(ctx, typeclass, type, at);
  return { typeclass, wanted: askedFor(ctx, type).wanted, again };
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
