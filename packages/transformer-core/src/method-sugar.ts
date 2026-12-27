/**
 * Instance-method sugar: `receiver.method(args)` -> `Companion.method(receiver, ...args)`
 * for a typeclass method (e.g. a derived `p.equals(q)` -> `Point.Eq.equals(p, q)`).
 *
 * Ported from the legacy `@typesugar/transformer` pipeline (PEP-056 Wave 1) --
 * the one capability transformer-core never had, which is why the browser
 * playground could never rewrite `.equals()`-style sugar (PEP-052's own
 * "Implementation status" section names this gap explicitly).
 *
 * @see PEP-056 Wave 1
 */

import * as ts from "typescript";

import {
  activatedCandidates,
  firstForMethod,
  hasMethodInstance,
  instancesForMethod,
  isBuiltinMethodReceiver,
  mayHaveMethod,
  methodInstanceReference,
  receiverTypes,
  reportNearInstance,
  reportAmbiguousMethod,
  reportExtensionCall,
  reportMethodChange,
  reportOnlyForWhole,
  isExtendFallbackCall,
  typeclassesOfMethodFor,
  writtenInstance,
  getOpMapForTypeclass,
  type MethodCall,
  type MethodUse,
  type RewrittenCall,
} from "@typesugar/macros";

import {
  MacroContextImpl,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  preserveSourceMap,
  cloneMoved,
  rewrittenArgumentCount,
  type MacroDefinition,
  type OfferedMethod,
  type TypeclassRef,
} from "@typesugar/core";

import { startsMacroChain } from "./import-resolution.js";
import { chainsOf } from "./optional-chain.js";
import {
  mayHaveExtension,
  receiverTypeAt,
  sugaredReceiverTypeOf,
  typeOfExpression,
  type ResolveMacroFn,
  type ResolveExtensionFn,
} from "./rewriting.js";
import type { VisitFn } from "./transformer-utils.js";
import { writtenCallsOf } from "./written-calls.js";

/**
 * Resolve `receiver.method(args)` as a typeclass instance method and rewrite it
 * to the companion call `Companion.method(receiver, ...args)`.
 *
 * Maps the method name to the typeclass(es) declaring it, then looks up an
 * instance for the receiver's type. Of several, the best match and then the
 * nearest is called; two that tie are an error, which says how to choose.
 *
 * Gated on activation, mirroring `tryRewriteTypeclassOperator`: method sugar
 * only rewrites if the using file activated the declaring typeclass's method
 * syntax -- either by importing a `@syntax-methods <TC>` (or
 * `@syntax-operators <TC>`, tier 3 superset of tier 2) marker module, or by
 * defining the typeclass in this file ("you don't import what you define").
 * No activation -> the call stays a plain, unrewritten method call (a native
 * TS compile error if the type has no such method, same as without typesugar).
 *
 * Called from the same call-expression dispatch site as
 * `tryRewriteExtensionMethod` and `tryRewriteOpaqueMethodCall` (all three
 * rewrite `receiver.method(args)`), as the LAST resort once both have been
 * exhausted -- mirroring the legacy pipeline's precedence, where the type
 * rewrite registry (opaque erasure) and a native/extension method both took
 * priority over typeclass method sugar. Since this function is a sibling
 * dispatcher rather than nested inside `tryRewriteExtensionMethod` the way
 * legacy nested it, it independently re-checks the guards legacy's shared
 * call chain applied before ever reaching method-sugar resolution: an
 * opted-out scope, an expression-macro receiver, an unreliable receiver type,
 * and a receiver that already has a *native* property/method of this name
 * (unless an extension forces the rewrite, e.g. an interface augmentation
 * with no real implementation).
 */
export function tryResolveTypeclassMethod(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression
): ts.Expression | undefined {
  // Skip synthetic nodes (from macro-generated code) -- the type checker can
  // throw on nodes whose symbols lack initialized links.
  if (isSyntheticNode(node)) {
    return undefined;
  }

  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "extensions")) {
    return undefined;
  }

  const propAccess = node.expression as ts.PropertyAccessExpression;
  const methodName = propAccess.name.text;
  const receiver = propAccess.expression;
  // For errors: the call as written. A new one starts before its comments and line breaks.
  const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;

  // `extend(x).m()` with no instance above it and no extension. It asks for an
  // instance, whatever is activated and whatever members `x` has.
  const isExtend = isExtendFallbackCall(node);

  const activated = activatedCandidates(ctx, methodName);
  // Nothing in the file can give the method, so the type of `x` needn't be asked.
  if (activated.length === 0 && !isExtend && !mayHaveExtension(ctx, methodName)) return undefined;

  // The call of a macro that takes the whole chain (`match(x).case(p)`) is never
  // typeclass method sugar.
  const resolve = (callee: ts.Expression, name: string): MacroDefinition | undefined =>
    resolveMacroFromSymbol(callee, name, "expression");
  if (startsMacroChain(ctx, receiver, resolve)) return undefined;

  let receiverType = receiverTypeAt(ctx, node as MethodCall);
  // `const c = p.clone(); c.equals(p)`: `c` is typed from a call the checker
  // could not type (an error type). Recover it from the sugar it initialises
  // from (docs start #3).
  if (!ctx.isTypeReliable(receiverType)) {
    receiverType =
      sugaredReceiverTypeOf(ctx, resolveExtensionFromImports, node as MethodCall).type ??
      receiverType;
  }
  if (!ctx.isTypeReliable(receiverType)) {
    return undefined;
  }

  // If the receiver's type NATIVELY declares this method, leave the call alone
  // -- unless an in-scope extension forces the rewrite (e.g. the interface was
  // augmented to satisfy the type checker but has no real implementation).
  // Mirrors the equivalent guard in `tryRewriteExtensionMethod`; recomputed
  // here rather than shared because this function runs as an independent
  // sibling dispatcher, not nested inside that one.
  const existingProp = receiverType.getProperty(methodName);
  const imported = resolveExtensionFromImports(node, methodName, receiverType);
  const ext =
    ts.isIdentifier(receiver) && imported?.qualifier === receiver.text ? undefined : imported;
  const value = { type: receiverType, expression: receiver };
  const asked = {
    method: methodName,
    receiver: value,
    argumentCount: rewrittenArgumentCount(node),
  };
  if (existingProp && !ext && !isExtend) {
    // remove-in 0.7.0: this, with TS9054. 0.5 went by `T | undefined`, which has no method.
    if (activated.length > 0 && ts.isOptionalChain(propAccess)) {
      reportMethodChange(ctx, { ...asked, at }, undefined);
    }
    return undefined;
  }
  /** An import of an instance offers the method, whatever is activated. */
  const offers = ext?.offers;

  if (activated.length === 0 && !isExtend && !offers) return undefined;

  const views = receiverViews(ctx, receiver, receiverType, offers);
  const use = { ...asked, at: node, offers, isExtend };
  const types = views.map((view) => view.type);
  const typeclasses = typeclassesOfMethodFor(ctx, use, types);
  if (typeclasses.length === 0) return undefined;
  const candidates = typeclasses.map((typeclass) => ({ typeclass }));

  const typeName = ctx.typeChecker.typeToString(views[0].type);
  const chosen = chosenInstances(ctx, use, views);
  const [matched, ...tied] = chosen?.instances ?? [];
  if (chosen && tied.length > 0) {
    const named = [matched, ...tied].map((one) => ({
      typeclass: one.typeclass,
      name: writtenInstance(one),
    }));
    reportAmbiguousMethod(ctx, at, methodName, chosen.view.type, named, isExtend);
    return undefined;
  }

  if (!chosen) {
    const askedTypes = types.filter((t) => isExtend || offers || !isBuiltinMethodReceiver(t));
    const text = isExtend ? `extend(...).${methodName}()` : `'.${methodName}()'`;
    // remove-in 0.7.0: this, with TS9054. `extend` has done it.
    if (!isExtend) {
      // 0.5 looked for the instance type of a class too, and not for what a value is narrowed from.
      const before = views.filter((v, i) => i === 0 || v.isStatic).map((v) => v.type);
      reportMethodChange(ctx, { ...use, at }, undefined, before);
    }
    if (mayHaveMethod(ctx.typeChecker, receiverType, methodName)) return undefined;
    if (reportOnlyForWhole(ctx, typeclasses, receiverType, at)) return undefined;
    reportNearInstance(ctx, at, `${text} on '${typeName}'`, candidates, askedTypes);
    return undefined;
  }

  const factory = ctx.factory;
  const instance = methodInstanceReference(ctx, matched, use);
  if (!instance) return undefined;
  const methodAccess = factory.createPropertyAccessExpression(instance, methodName);

  // The receiver becomes the first argument; existing args follow. A static
  // receiver (the class itself) is not an argument. `super` is not an
  // expression: the object `super.equals(o)` calls the method on is `this`.
  if (!chosen.view.isStatic) {
    chainsOf(ctx).keep(node, typeOfExpression(ctx, resolveExtensionFromImports));
  }
  const visitedArgs = node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression);
  const receiverArg = (): ts.Expression =>
    receiver.kind === ts.SyntaxKind.SuperKeyword
      ? factory.createThis()
      : cloneMoved(ts.visitNode(receiver, visit) as ts.Expression);
  const rewritten = factory.createCallExpression(
    methodAccess,
    undefined,
    chosen.view.isStatic ? visitedArgs : [receiverArg(), ...visitedArgs]
  );

  if (verbose) {
    console.log(
      `[typesugar] Rewriting typeclass method: ${typeName}.${methodName}() -> ` +
        `${matched.typeclass.name}<${typeName}>.${methodName}(...)`
    );
  }

  return preserveSourceMap(rewritten, node);
}

// remove-in 0.7.0: this, with TS9054
/** TS9054 for a method call that is written as one of a function: `near.join(a, b)`, for `a.join(b)`. */
export function reportWrittenMethod(ctx: MacroContextImpl, node: ts.CallExpression): void {
  const { arguments: args } = node;
  const { methods } = writtenCallsOf(ctx.sourceFile) ?? {};
  if (!methods?.size || isSyntheticNode(node)) return;
  // After a `?.` the text has the start of the chain there too, which is out of `node` by now.
  const { expression: written } = ts.getOriginalNode(node, ts.isCallExpression) ?? node;
  const name = ts.isPropertyAccessExpression(written) ? written.name : written;
  const { method, offers } = methods.get(name.getStart(ctx.sourceFile)) ?? {};
  if (method === undefined) return;
  const [value] = args;
  const receiver = { type: ctx.typeChecker.getTypeAtLocation(value), expression: value };
  // The value is where the call starts in the source.
  const argumentCount = args.some(ts.isSpreadElement) ? undefined : args.length;
  const use = { method, receiver, at: value, offers, argumentCount };
  if (!offers) {
    reportExtensionCall(ctx, use);
    return;
  }
  const [instance] = instancesForMethod(ctx, use);
  if (instance) reportMethodChange(ctx, use, instance);
}

/**
 * The type a typeclass method-sugar call (`p.clone()`) will have after its
 * rewrite, for a call the checker typed as an error: when exactly one
 * activated typeclass declaring `method` has an instance (or a `@derive`
 * companion) for the receiver, and that method's declared return type is the
 * typeclass's own type parameter (`clone(a: A): A`), the result is the type the
 * instance is for: the receiver's own, or for a class (`User.fromJson(json)`)
 * its instance type, by the same {@link receiverViews} as the rewrite. Anything
 * else (other return types, ambiguity) is not inferred.
 *
 * `call` is a node of the program, and `receiverType` the type of its receiver,
 * recovered when that is sugar too ({@link sugaredReceiverTypeOf}). Quiet
 * by design: it reports nothing, because the call it inspects is itself
 * rewritten (and diagnosed) on its own visit.
 */
export function rewrittenSugarCall(
  ctx: MacroContextImpl,
  call: MethodCall,
  receiverType: ts.Type
): RewrittenCall | undefined {
  const methodName = call.expression.name.text;
  const receiver = call.expression.expression;
  if (receiverType.getProperty(methodName)) return undefined;

  if (activatedCandidates(ctx, methodName).length === 0) return undefined;

  const views = receiverViews(ctx, receiver, receiverType);
  const use = { method: methodName, receiver: { type: receiverType }, at: call };
  const chosen = chosenInstances(ctx, use, views);
  if (!chosen) return undefined;
  const [instance, another] = chosen.instances;
  // An error, which the call's own rewrite reports.
  if (another || !hasMethodInstance(instance)) return undefined;
  return { type: returnedByMethod(ctx, instance.typeclass, methodName, chosen.view.type) };
}

/** What a method of `typeclass` returns, for the type of its instance: known where it is that type (`clone(a: A): A`). */
export function returnedByMethod(
  ctx: MacroContextImpl,
  typeclass: TypeclassRef,
  methodName: string,
  type: ts.Type | undefined
): ts.Type | undefined {
  const def = getOpMapForTypeclass(ctx.program, typeclass)?.def;
  const method = def?.methods.find((m) => m.name === methodName);
  return def && method?.returnType === def.typeParam ? type : undefined;
}

/** A type to resolve the method's instance for. */
interface ReceiverView {
  type: ts.Type;
  /** The receiver only names the type, and is not passed as an argument. */
  isStatic: boolean;
}

/**
 * What `receiver.method()` can be a call on, in order. An ordinary value: its
 * own type, then the one that it is narrowed from. A class, or the companion namespace of an interface or type alias
 * (`User.fromJson(json)`): the instance type, whose instance the call goes to
 * without the receiver. The same value under another name (`const U = User`, a
 * parameter): an instance declared for the value's own type
 * (`@impl Members<typeof User>`), then the instance type. An import that `offers`
 * the method does so for the value.
 */
function receiverViews(
  ctx: MacroContextImpl,
  receiver: ts.Expression,
  receiverType: ts.Type,
  offers?: OfferedMethod
): ReceiverView[] {
  const checker = ctx.typeChecker;
  let named: ts.Symbol | undefined;
  if (
    (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver)) &&
    !isSyntheticNode(receiver)
  ) {
    named = checker.getSymbolAtLocation(receiver);
    if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
  }
  if (named && hasInstanceSide(named)) {
    const instance = { type: checker.getDeclaredTypeOfSymbol(named), isStatic: true };
    return offers ? [{ type: receiverType, isStatic: false }, instance] : [instance];
  }

  const [own, ...declared] = receiverTypes(ctx, { type: receiverType, expression: receiver }).map(
    (type): ReceiverView => ({ type, isStatic: false })
  );
  const sym = receiverType.getSymbol();
  // Dropping the receiver must not drop work it does (`load().fromJson(json)`).
  return sym &&
    hasInstanceSide(sym) &&
    isTypeValue(checker, receiverType) &&
    isPlainReference(receiver)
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

/** The instances that the call is of: several if they tie. None, with a warning, if the lookup fails. */
function chosenInstances(ctx: MacroContextImpl, use: MethodUse, views: readonly ReceiverView[]) {
  try {
    return firstForMethod(ctx, use, views);
  } catch (error) {
    ctx.reportWarning(
      use.at,
      `typesugar could not resolve an instance for '.${use.method}()' (${error}); the call is left as it is.`
    );
    return undefined;
  }
}
