// remove-in 0.7.0: this file, which is TS9054 for the calls of methods, and its calls
/**
 * TS9054 for `x.m()` and `extend(x).m()`: the call gets another instance than typesugar 0.5 gave it,
 * a function, the value's own method, or an error. What instances 0.5 used, and the words, are in
 * previous-answers.ts, and what a call gets now is in method-instance.ts.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): the imports and the declarations as
 * they are in the source, and the lookups of those two files.
 */

import * as ts from "typescript";
import {
  isLink,
  isReference,
  isSyntheticNode,
  isWrittenChain,
  questionOf,
  sourceTextOf,
  TypeclassRefSet,
  type MacroContext,
  type StandaloneExtensionInfo,
} from "@typesugar/core";
import { isSameTarget, type Use } from "./advice.js";
import { derivedTypeclassesAt } from "./derived-values.js";
import {
  checkImportedSymbolForExtension,
  chooseExtensionMatch,
  declaresMethod,
  entriesNamed,
  findImportedExtensionMatches,
  findLocalExtensionMatches,
  hasOwnMethod,
  importedInstances,
  isGlobalAugmentationStub,
  isImportExtensionInScopeAt,
  localCandidateFor,
  localExtensionDeclarations,
  mayHaveMethod,
  providersOf,
  receiverOwnMember,
  type ExtensionImportEnv,
} from "./extension-imports.js";
import { mayNameInstance } from "./instance-extraction.js";
import { foundText, nameOf, othersOf, type Found, type PlacedInstance } from "./instance-lookup.js";
import { hasLongTag, isAutomatic, type ScannedInstance } from "./instance-scanner.js";
import type { InstanceUse } from "./instance-use.js";
import {
  firstForMethod,
  instancesForMethod,
  isBuiltinMethodReceiver,
  type MethodInstance,
  type MethodUse,
} from "./method-instance.js";
import { changeText, foundOf, placedConstant, previousAnswer, report } from "./previous-answers.js";
import { activatedMethodTypeclasses } from "./syntax-activation.js";
import { membersOf, withoutThis } from "./same-type.js";
import { isSameTypeByIdentity } from "./type-matching.js";
import { instanceTypeclassRef, sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";
import { getTypeclassesDeclaringMethod } from "./typeclass-index.js";

// ============================================================================
// The calls to report
// ============================================================================

/** A call of a method, with what only TS9054 asks about it. */
export interface CalledMethod extends MethodUse {
  /** How many arguments the instance's method gets. Undefined where that isn't known. */
  readonly argumentCount?: number;
  /** The types that the call can be for, where the receiver is a class: `User`, of `User.fromJson()`. */
  readonly types?: readonly ts.Type[];
}

/** What a call of a method gets now: an instance, a function, the value's own method, or an error. */
type MethodNow =
  | Pick<MethodInstance, "typeclass" | "type" | "result">
  | { readonly extension: CalledExtension }
  | "own"
  | "error";

/**
 * TS9054 for the call of a method that gets `now`, or no instance, if 0.5 called something else.
 * Without an instance it is a call of an extension, of the value's own method, or an error.
 * `left` is what `extend(x)?.m()` goes on as if nothing is for the whole of `x`: `x?.m()`, which looks
 * for an instance again. A call that gets its code from {@link changeOfInstance} is reported there.
 */
export function reportMethodChange(
  ctx: MacroContext,
  use: CalledMethod,
  now: MethodInstance | undefined,
  left?: CalledMethod
): void {
  const instead = (): MethodNow => {
    const { method, receiver, at, argumentCount } = left ?? use;
    // What `extend(x)` is for has to be known.
    if (use.isExtend && receiver.type.flags & ts.TypeFlags.Any) return "error";
    const asked = [method, receiver.type, argumentCount] as const;
    const extension = extensionNow(importsOf(ctx), at, !!use.isExtend, ...asked);
    if (extension === "ambiguous") return "error";
    if (extension) return { extension };
    // For `use` itself the caller has looked, or the value declares the method.
    const [instance] = left ? instancesForMethod(ctx, left) : [];
    if (instance) return instance;
    // `extend(x)` of an `x` that may be `undefined` is an error (`reportNothingExtends`).
    const { type } = use.receiver;
    if (use.isExtend && ctx.typeChecker.getNonNullableType(type) !== type) return "error";
    return mayHaveMethod(ctx.typeChecker, receiver.type, method) ? "own" : "error";
  };
  reportOtherMethod(ctx, use.at, methodBefore(ctx, use), now ?? instead());
}

/** The same for a call of an extension, by now `label(row)` or `format.label(row)`. */
export function reportExtensionCall(ctx: MacroContext, use: CalledMethod): void {
  const { method, receiver } = use;
  // Else 0.5 had nothing other to call.
  if (
    getTypeclassesDeclaringMethod(ctx.program, method).length > 0 ||
    hasSeveralExtensionsNamed(importsOf(ctx), method) ||
    mayCallOwn(ctx.typeChecker, receiver.type, method) ||
    wasEntryInlined(ctx, use)
  ) {
    reportMethodChange(ctx, use, undefined);
  }
}

/** The same for a call that gets the code of `instance`, once what TS9053 says of that is known. */
export function changeOfInstance(
  ctx: MacroContext,
  use: CalledMethod,
  instance: MethodInstance
): NonNullable<InstanceUse["reportChange"]> {
  return (known) => {
    // The error says why there is none.
    if (instance.result.kind === "none") return;
    reportOtherMethod(ctx, use.at, methodBefore(ctx, use), instance, known);
  };
}

function importsOf(ctx: MacroContext): ExtensionImportEnv {
  const { program, sourceFile, typeChecker: checker } = ctx;
  return { checker, program, sourceFile, warn: (node, text) => ctx.reportWarning(node, text) };
}

// ============================================================================
// What 0.5 called
// ============================================================================

/** What 0.5 went by for a call of a method: `extend(x).show()` and `x.show()`. */
interface MethodBefore extends Pick<
  CalledMethod,
  "method" | "receiver" | "isExtend" | "argumentCount"
> {
  /** The typeclasses whose nearest instance it took, and the types that it looked for, in turn. */
  readonly typeclasses: readonly TypeclassRef[];
  readonly types: readonly ts.Type[];
  /**
   * `x.show()` was the value's own, whatever instance there is. Of a member of type `any`, only if no
   * extension fits. For `extend(x)` its instance came first.
   */
  readonly isOwn: boolean;
  /** Has the value a method that only a `declare global` declares? It came after an extension. */
  readonly isStub: boolean;
  /** The extension that it called: `x.show()` before the nearest instance, `extend(x).show()` after it. */
  readonly extension?: CalledExtension | "ambiguous";
  /** Asks again what the call gets now. */
  readonly again: () => readonly MethodInstance[];
}

/** What 0.5 called. Undefined for an error, or for nothing. */
type MethodThen =
  | { readonly typeclass: TypeclassRef; readonly type: ts.Type; readonly instance: PlacedInstance }
  /** The function `show`, or `format.show`. */
  | { readonly called: string; readonly isHidden?: boolean }
  | "own"
  | undefined;

/**
 * What 0.5 went by for the call. It didn't look for the type that a value is narrowed from, and
 * the type of `it` in `it?.label()` had its `null` and `undefined`. For `extend("a")` it was `string`
 * first.
 */
function methodBefore(ctx: MacroContext, use: CalledMethod): MethodBefore {
  const { method, receiver, argumentCount } = use;
  // No instance was for a class itself: `extend(User).m()` went on as `User.m()`.
  const isExtend = !!use.isExtend && !use.types;
  const { program, sourceFile, typeChecker: checker } = ctx;
  const active = activatedMethodTypeclasses(program, sourceFile);
  const chain = receiver.expression && chainStart(receiver.expression);
  const nullishOf = (e: ts.Expression): ts.TypeFlags =>
    nullishFlags(membersOf(checker.getTypeAtLocation(e)));
  const isCutShort = chain?.before.some((e) => !!nullishOf(e));
  const nullish = chain ? nullishOf(chain.start) | (isCutShort ? ts.TypeFlags.Undefined : 0) : 0;
  const isMaybe = !!nullish;
  const isLaterInChain = isMaybe && !chain?.isValue;
  const missing = isLaterInChain ? ts.TypeFlags.Undefined : nullish;
  // It compared types as they are written: for a `T` that is `Row | null`, `Label<T>` came first.
  const startType = chain?.isValue ? checker.getTypeAtLocation(chain.start) : undefined;
  const asBefore = (type: ts.Type): ts.Type => {
    if (!isMaybe) return type;
    const isStart = startType !== undefined && checker.getNonNullableType(startType) === type;
    return checker.getNullableType(isStart ? startType : type, missing);
  };
  const type = withoutThis(checker, receiver.type);
  const written = isExtend
    ? [...new Set([checker.getBaseTypeOfLiteralType(type), type])]
    : (use.types ?? [type]);
  const asked = [method, asBefore(receiver.type), argumentCount] as const;
  const how = { isExtend, isLaterInChain };
  const extension = extensionBefore(importsOf(ctx), use.at, how, ...asked);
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
      wasEntryInlined(ctx, use),
    isStub: !isExtend && !isMaybe && hasStub(checker, receiver.type, method),
    extension,
    again: () => {
      const views = use.types?.map((type) => ({ type }));
      return views
        ? (firstForMethod(ctx, use, views)?.instances ?? [])
        : instancesForMethod(ctx, use);
    },
  };
}

/** Does only a `declare global` declare the `method` of a `type`? 0.5 called that, a polyfill or not. */
function hasStub(checker: ts.TypeChecker, type: ts.Type, method: string): boolean {
  const own = checker.getNonNullableType(type).getProperty(method);
  return own !== undefined && isGlobalAugmentationStub(own);
}

/** Did 0.5 leave `x.m()` to a value of `type` where nothing else gave the method? */
function mayCallOwn(checker: ts.TypeChecker, type: ts.Type, method: string): boolean {
  return mayHaveMethod(checker, type, method) || hasStub(checker, type, method);
}

function typeclassesDerivedBy(ctx: MacroContext, type: ts.Type): TypeclassRefSet {
  const { program, typeChecker: checker } = ctx;
  const declarations = type.getSymbol()?.declarations ?? [];
  const derived = declarations.flatMap((d) => derivedTypeclassesAt(checker, d, program));
  return new TypeclassRefSet(derived.map(({ typeclass }) => typeclass));
}

/**
 * Did 0.5.0 put the body of the entry `method` of `value` in place of a call with `args`? `call` is
 * undefined where `value` is an argument itself: `label(value)`.
 */
export type EntryCheck = (
  ctx: MacroContext,
  value: ts.Identifier,
  method: string,
  args: readonly ts.Expression[],
  call: ts.CallExpression | undefined
) => boolean;

let entryCheck: EntryCheck | undefined;

/** Install the check, once: transformer-core puts the bodies in, and imports this package. */
export function setEntryCheck(check: EntryCheck): void {
  entryCheck = check;
}

/**
 * Did 0.5.0 put the body of an entry of the value here? It took a constant with a type like
 * `Record<string, F>` for an instance, whose type is written the same way (`Eq<Point>`).
 */
function wasEntryInlined(ctx: MacroContext, { method, receiver, at }: CalledMethod): boolean {
  const { expression } = receiver;
  const value = expression && isAddedNonNull(expression) ? expression.expression : expression;
  if (!value || !ts.isIdentifier(value) || isSyntheticNode(value) || !mayNameInstance(value)) {
    return false;
  }
  const call = at === expression ? expression.parent : (ts.getParseTreeNode(at) ?? at);
  if (!entryCheck || !ts.isCallExpression(call)) return false;
  return at === expression
    ? entryCheck(ctx, value, method, call.arguments.slice(1), undefined)
    : entryCheck(ctx, value, method, call.arguments, call);
}

/** Which of `null` and `undefined` are among `types`. */
function nullishFlags(types: readonly ts.Type[]): ts.TypeFlags {
  const flags = types.reduce((all, type) => all | type.flags, 0);
  return flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined);
}

/** The chain that the value of a call is in: `it?.label()`, `it?.last.label()`. */
interface ChainStart {
  /** What is before its last `?.`, which may be `null` or `undefined`: `it`. */
  readonly start: ts.Expression;
  /** Is that the value itself? */
  readonly isValue: boolean;
  /**
   * What is before the `?.`s in `start`, where its type doesn't show that they can cut the chain
   * short: `it` for `it?.find()?.label()`.
   */
  readonly before: readonly ts.Expression[];
}

function chainStart(value: ts.Expression): ChainStart | undefined {
  if (isSyntheticNode(value)) return undefined;
  const parent = value.parent as ts.Expression;
  const isWritten = ts.isCallExpression(parent) && isWrittenChain(parent);
  const question = questionOf(isWritten ? parent.expression : parent);
  if (!isWritten) {
    return question && { start: question.expression, isValue: question === parent, before: [] };
  }
  // `label(it!)` is written for the first, and `label(it!.last)` for the second.
  let added: ts.NonNullExpression | undefined;
  for (let e = value; isLink(e) || ts.isNonNullExpression(e); e = e.expression) {
    if (isAddedNonNull(e)) added = e;
  }
  if (!added) return undefined;
  // TypeScript narrows by what is before the arguments, and has it there not narrowed yet:
  // `it?.constructor…` for `label(it!)`, and `it?.find.constructor…` for `label(it?.find()!)`.
  const asked: ts.Expression[] = [];
  for (let q = question; q; q = questionOf(q.expression)) {
    if (isReference(q.expression)) asked.push(q.expression);
  }
  const start = added.expression;
  const isValue = added === value;
  const [last] = asked;
  return last && isReference(start)
    ? { start: last, isValue, before: [] }
    : { start, isValue, before: asked };
}

/** Is `e` the `it!` that typesugar writes for `it?.label()`, and no `!` of the source? */
function isAddedNonNull(e: ts.Expression): e is ts.NonNullExpression {
  return ts.isNonNullExpression(e) && !isSyntheticNode(e) && !sourceTextOf(e).endsWith("!");
}

/** What 0.5 called where `now` is called. */
function methodThen(
  ctx: MacroContext,
  at: ts.Node,
  { method, receiver, typeclasses, types, extension, isExtend, isOwn, isStub }: MethodBefore,
  now: Found | undefined
): MethodThen {
  if (isOwn && !isExtend) return "own";
  const isThis = (tc: TypeclassRef, t: ts.Type): boolean =>
    !!now && sameTypeclassRef(tc, now.sought.typeclass) && t === now.sought.type;
  const nearestFor = (asked: readonly ts.Type[]) =>
    typeclasses.flatMap((typeclass) => {
      for (const type of asked) {
        const sought = { typeclass, type };
        const options = { at, isWidened: true, isNearOnly: true };
        const answer = previousAnswer(
          ctx,
          sought,
          isThis(typeclass, type) ? now : undefined,
          options
        );
        if (answer === "the same") return now ? [{ ...sought, instance: now.instance }] : [];
        if (typeof answer === "object") return [{ ...sought, instance: answer }];
      }
      return [];
    });
  const isRefused = extension === "ambiguous";
  const { name, instance, isHidden } = isRefused ? {} : (extension ?? {});
  const byExtension =
    instance &&
    ({
      typeclass: instance.typeclass,
      type: receiver.type,
      instance: placedConstant(ctx, instance.typeclass, instance, receiver.type),
    } as const);
  const extended = byExtension ?? (name === undefined ? undefined : { called: name, isHidden });
  if (isExtend) {
    // `extend(x)` asked first, and then it was as for `x`.
    const [first] = nearestFor(types.slice(0, 1));
    if (first) return first;
    if (isOwn) return "own";
    if (isRefused) return undefined;
    const then = extended ?? nearestFor(types.slice(1))[0];
    if (then) return then;
  } else {
    if (isRefused) return undefined;
    if (extended) return extended;
    if (isStub) return "own";
    const [first, another] = nearestFor(types);
    // Two typeclasses with an instance: 0.5 refused that.
    if (first) return another ? undefined : first;
  }
  const { typeChecker: checker } = ctx;
  const mayHave = (t: ts.Type): boolean => mayCallOwn(checker, t, method);
  const holdsUnknown = (t: ts.Type): boolean =>
    entriesNamed(checker, t, method).some((entry) => entry.flags & ts.TypeFlags.Unknown);
  // `extend(x).m()` was `x.m()`, whatever the type said.
  const isPlain = isExtend
    ? membersOf(receiver.type).some((t) => mayHave(t) || holdsUnknown(t))
    : mayHave(receiver.type);
  return isPlain ? "own" : undefined;
}

// ============================================================================
// Extensions
// ============================================================================

/** An instance that the file imports by name. */
interface ImportedInstance {
  readonly typeclass: TypeclassRef;
  readonly exportName: string;
  readonly declaration: ts.VariableDeclaration;
}

/** What a call of a method runs that no lookup finds: `label`, or `format.label`. */
interface CalledExtension {
  readonly name: string;
  /** Where it is the method of an instance. */
  readonly instance?: ImportedInstance;
  /** Its name means a parameter or a local at the call, so the call can't be written with it. */
  readonly isHidden?: boolean;
}

type FoundExtension = CalledExtension | "ambiguous" | undefined;

/**
 * What `find` gives at the call. `extend(x).label()` goes on to the top of the file, as the rewrite does:
 * it calls the function also where a parameter or a local has its name.
 */
function orHidden(
  { sourceFile }: ExtensionImportEnv,
  at: ts.Node,
  isExtend: boolean,
  find: (at: ts.Node) => FoundExtension
): FoundExtension {
  const found = find(at);
  if (found || !isExtend) return found;
  const hidden = find(sourceFile);
  return typeof hidden === "object" ? { ...hidden, isHidden: true } : hidden;
}

/** `label`, for a receiver of a type, with this many arguments. */
type AskedExtension = readonly [
  method: string,
  receiver: ts.Type,
  argumentCount: number | undefined,
];

/**
 * The extension that `x.label()` at `at` calls: the file's own first, then an import's. The rewrite
 * reports what is wrong with it.
 */
function extensionNow(
  env: ExtensionImportEnv,
  at: ts.Node,
  isExtend: boolean,
  ...asked: AskedExtension
): FoundExtension {
  return orHidden(env, at, isExtend, (at) => {
    const own = ownExtension(env, at, ...asked);
    if (own) return own;
    const matches = importedExtensions(env, ...asked);
    const { match } = chooseExtensionMatch(
      matches.filter((m) => isInScope(env, at, asked[0], m.ext.qualifier))
    );
    // One that only offers the method is for the lookup.
    if (!match || match.ext.offers) return undefined;
    return { name: writtenName(match.ext), instance: match.instance };
  });
}

/**
 * The one that 0.5 called. It took other instances of the imports, and refused the call of an
 * instance's method that a function also was.
 */
function extensionBefore(
  env: ExtensionImportEnv,
  at: ts.Node,
  {
    isExtend,
    isLaterInChain,
  }: {
    readonly isExtend: boolean;
    /** The receiver is `it?.last`. Its `undefined` is one of the checker's own, which no instance was for. */
    readonly isLaterInChain: boolean;
  },
  ...asked: AskedExtension
): FoundExtension {
  const before = { ...env, isBefore: true };
  return orHidden(env, at, isExtend, (at) => {
    const own = ownExtension(before, at, ...asked);
    if (own) return own;
    const instance = isLaterInChain ? undefined : importedInstanceBefore(before, ...asked);
    const others = importedExtensions(before, ...asked).filter((m) => !m.instance && !m.ext.offers);
    const { match, ambiguous } = chooseExtensionMatch(others);
    if (instance ? match : ambiguous) return "ambiguous";
    const qualifier = instance?.exportName ?? match?.ext.qualifier;
    if (!isInScope(env, at, asked[0], qualifier)) return undefined;
    if (instance) return { name: `${instance.exportName}.${asked[0]}`, instance };
    return match && { name: writtenName(match.ext) };
  });
}

/** Does `label`, or `format` of `format.label`, mean the import at `at`, and no parameter or local? */
function isInScope(
  env: ExtensionImportEnv,
  at: ts.Node,
  methodName: string,
  qualifier: string | undefined
): boolean {
  const location = ts.getParseTreeNode(at) ?? env.sourceFile;
  const extension = { methodName, forType: "", qualifier };
  return isImportExtensionInScopeAt(env.checker, location, extension);
}

function writtenName({ qualifier, methodName }: StandaloneExtensionInfo): string {
  return qualifier === undefined ? methodName : `${qualifier}.${methodName}`;
}

function ownExtension(
  env: ExtensionImportEnv,
  at: ts.Node,
  ...asked: AskedExtension
): CalledExtension | undefined {
  const location = ts.getParseTreeNode(at) ?? env.sourceFile;
  const { match } = chooseExtensionMatch(findLocalExtensionMatches(env, location, ...asked));
  return match && { name: writtenName(match.ext) };
}

function importedExtensions(env: ExtensionImportEnv, ...asked: AskedExtension) {
  const instanceOf = (ident: ts.Identifier): ImportedInstance | undefined => {
    const [instance] = importedInstances(env, ident) ?? [];
    const { origin } = instance ?? {};
    if (!origin || !ts.isVariableDeclaration(origin)) return undefined;
    const typeclass = instanceTypeclassRef(instance);
    return { typeclass, exportName: ident.text, declaration: origin };
  };
  return findImportedExtensionMatches(env, ...asked).map((match) => ({
    ...match,
    instance: match.ext.qualifier === undefined ? undefined : instanceOf(match.ident),
  }));
}

/**
 * The imported instance whose method 0.5 called: the first with a long tag, or a tag on its import,
 * that is for the type, or for a union that has all of it.
 */
function importedInstanceBefore(
  env: ExtensionImportEnv,
  ...[methodName, receiverType, argumentCount]: AskedExtension
): ImportedInstance | undefined {
  const { checker, sourceFile } = env;
  if (receiverOwnMember(env, methodName, receiverType).hasNativeMember) return undefined;
  // `"a"` was a `string`, and `"a" | undefined` was itself.
  const isLiteral = membersOf(receiverType).every((part) => part.flags & ts.TypeFlags.Literal);
  const receiver = isLiteral ? checker.getBaseTypeOfLiteralType(receiverType) : receiverType;
  const isAmong = (type: ts.Type, types: readonly ts.Type[]): boolean =>
    types.some((t) => isSameTypeByIdentity(checker, type, t, 0));
  const serves = ({ forType }: ScannedInstance): boolean =>
    !!forType &&
    (isAmong(receiver, [forType]) ||
      (forType.isUnion() && membersOf(receiver).every((t) => isAmong(t, forType.types))));
  for (const { ident, optedIn } of providersOf(sourceFile, methodName, env)) {
    const instance = importedInstances(env, ident)?.find(
      (one) => (optedIn || (!!one.origin && hasLongTag(one.origin))) && serves(one)
    );
    const declaration = instance?.origin;
    if (!declaration || !ts.isVariableDeclaration(declaration)) continue;
    const isFor = checkImportedSymbolForExtension(
      checker,
      ident,
      methodName,
      receiverType,
      env.program,
      argumentCount,
      env
    );
    if (!isFor) continue;
    const typeclass = instanceTypeclassRef(instance);
    return { typeclass, exportName: ident.text, declaration };
  }
  return undefined;
}

/** Can more than one import or declaration of the file have an extension `methodName`? Read by name. */
function hasSeveralExtensionsNamed(env: ExtensionImportEnv, methodName: string): boolean {
  const { sourceFile } = env;
  const own = localExtensionDeclarations(sourceFile).filter((d) =>
    localCandidateFor(d, methodName)
  );
  return own.length + providersOf(sourceFile, methodName, env).length > 1;
}

// ============================================================================
// The words
// ============================================================================

/** TS9054 for the call of a method at `at` that gets `now`, if 0.5 called something else. */
function reportOtherMethod(
  ctx: MacroContext,
  at: ts.Node,
  asked: MethodBefore,
  now: MethodNow,
  /** The instances that TS9053 has named as the ones not used. */
  known: readonly PlacedInstance["identity"][] = []
): void {
  const { typeChecker: checker } = ctx;
  const { method, receiver } = asked;
  const found =
    typeof now === "object" && "result" in now ? foundOf(ctx, now, now.result) : undefined;
  const then = methodThen(ctx, at, asked, found);
  if (!then || then === now) return;
  const named = nowNamed(ctx, now, receiver.type);
  const words = {
    subject: `This ${method}()`,
    answer: found
      ? `uses ${foundText(found)}`
      : (named?.text ?? (now === "own" ? "calls the value's own" : "has no instance")),
  };
  /** Where no tag or import gives `before` back, only another call does, if any can be written. */
  const reportCall = (before: string, to: string, call: string | undefined): void => {
    const helps = call === undefined ? [] : [`To ${to}, write ${call}`];
    report(ctx, at, { notes: [], helps }, { ...words, before });
  };
  if (then === "own" || "called" in then) {
    // The error says what is wrong.
    if (now === "error") return;
    if (then === "own") {
      // Not all of the value may have the method: `extend(x)` had no error for that.
      const isPossible = membersOf(receiver.type).every((t) => mayCallOwn(checker, t, method));
      const call = isPossible ? ownCallText(asked) : undefined;
      if (hasStub(checker, receiver.type, method)) {
        // Whether the program has it as well can't be told.
        reportCall("called the one that a `declare global` declares", "call that one", call);
        return;
      }
      reportCall("called the value's own", "call the value's own", call);
      return;
    }
    const { called, isHidden } = then;
    // That both have the method is an error too, unless an entry stops the function.
    const isStopped = hasOwnMethod(checker, receiver.type, method);
    const isBoth = !!found && !asked.isExtend && !isStopped;
    if (isBoth || called === named?.called) return;
    const call = isHidden ? undefined : callText(asked, called);
    reportCall(`called the function ${called}`, "call the function", call);
    return;
  }
  const { typeclass, type, instance: previous } = then;
  const { identity, resolved } = previous;
  if (identity === (found?.instance.identity ?? named?.identity)) return;
  if (known.includes(identity)) return;
  // The error says why an instance that has its tag isn't used.
  if (now === "error" && isAutomatic(resolved)) return;
  const name = nameOf(previous);
  const before = `used ${name}`;
  // An extension comes before each instance, or is an error beside it, and so does a method that the
  // value declares: no tag or import changes that. `extend(x)` asks for an instance first.
  const isFixed =
    !asked.isExtend &&
    (now === "own"
      ? declaresMethod(checker, receiver.type, method)
      : typeof now === "object" && "extension" in now);
  if (isFixed) {
    // Of what the file can't name there is nothing to write.
    const call =
      resolved.source === "module-scan" ? undefined : callText(asked, `${name}.${method}`);
    reportCall(before, `use ${name}`, call);
    return;
  }
  const wanted = [{ type, by: "written" as const }];
  const use: Use = {
    typeclass,
    types: [type],
    others: othersOf(ctx, typeclass, wanted, undefined),
    gets: (one) => {
      const [first, ...more] = asked.again();
      const got = first && foundOf(ctx, first, first.result);
      if (!one || !got || more.length > 0 || !isSameTarget(got, one)) return false;
      const then = methodThen(ctx, at, asked, got);
      if (typeof then !== "object" || !("instance" in then)) return false;
      return then.instance.identity === got.instance.identity;
    },
  };
  const change = changeText(ctx, use, previous, found, { nowOf: found?.sought.typeclass });
  report(ctx, at, change, { ...words, before });
}

/** What `now` names that no lookup found. */
function nowNamed(
  ctx: MacroContext,
  now: MethodNow,
  type: ts.Type
):
  | {
      readonly text: string;
      readonly identity?: PlacedInstance["identity"];
      readonly called?: string;
    }
  | undefined {
  if (typeof now !== "object" || "result" in now) return undefined;
  const { name, instance } = now.extension;
  if (!instance) return { text: `calls the function ${name}`, called: name };
  const placed = placedConstant(ctx, instance.typeclass, instance, type);
  return { text: `uses ${nameOf(placed)}`, identity: placed.identity };
}

/** The receiver as it is written, if it is. */
function writtenReceiver({ receiver: { expression } }: MethodBefore): ts.Expression | undefined {
  return expression && !isSyntheticNode(expression) ? expression : undefined;
}

/** `label(row)`, for the function `called`. */
function callText(asked: MethodBefore, called: string): string {
  const value = writtenReceiver(asked);
  const more = asked.argumentCount === 1 ? "" : ", ...";
  return `${called}(${value ? sourceTextOf(value) : "x"}${more})`;
}

/** `row["label"]()`, which is no call of an instance's method. */
function ownCallText(asked: MethodBefore): string {
  const { method, argumentCount } = asked;
  const args = argumentCount === 1 ? "()" : "(...)";
  const value = writtenReceiver(asked);
  if (!value) return `x["${method}"]${args}`;
  const text = sourceTextOf(value);
  const written = ts.isLeftHandSideExpression(value) ? text : `(${text})`;
  // `it?.label()` is `label(it!)` by now if an import offers the method.
  const question = chainStart(value)?.isValue ? "?." : "";
  return `${written}${question}["${method}"]${args}`;
}
