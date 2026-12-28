/**
 * Extension method rewriting, operator overloading, HKT transformation,
 * and tagged template / type macro handling.
 *
 * Each function takes explicit parameters instead of relying on class state,
 * so the MacroTransformer methods become thin delegation wrappers.
 */

import * as ts from "typescript";

import {
  getOperatorString,
  isKindAnnotation,
  transformHKTDeclaration,
  getOperatorCandidates,
  getTypeclassesDeclaringMethod,
  resolveInstance,
  reportNearInstance,
  resolveOperatorInstance,
  reportOtherUse,
  resolveDictionaryInScope,
  companionAssignedBefore,
  scanWarnings,
  derivedTypeclassesOf,
  sameTypeclassRef,
  type ResolvedInstance,
  rewrittenOperandType,
  isPrimitiveTypedBinary,
  isPrimitiveByFlags,
  declaredDispatchTypes,
  admitsNullish,
  isNullOrUndefinedExpr,
  type OperatorChainHooks,
  chooseExtensionMatch,
  findLocalExtensionMatches,
  mayHaveLocalExtension,
  mayHaveExtensionNamed,
  extensionCallSignatures,
  extensionCallSite,
  implicitLeft,
  takesInstance,
  reportUndefinedInstances,
  findImportedExtensionMatches,
  isImportExtensionInScopeAt,
  hasOwnMethod,
  isGlobalAugmentationStub,
  mayHaveMethodEntry,
  reportExtensionCall,
  isBuiltInMethod,
  isExtendFallbackCall,
  extendedValue,
  constantOf,
  hasMethodInstance,
  instancesForMethod,
  type MethodInstance,
  isMadeWithSugar,
  sugaredReceiverType,
  sugaredType,
  isRead,
  sameExtensionTarget,
  type ImportedExtensionMatch,
  type LocalExtensionMatch,
  type KnownType,
  type Value,
  type MethodCall,
  type RewrittenCall,
  type SugaredType,
  type SugaredTypeHost,
  programHasImplicits,
  untypedInitializer,
  builtOn,
  isMethodCall,
  activatedCandidates,
} from "@typesugar/macros";

import {
  cloneNodeDeep,
  isLabelValueWrapper,
  MacroContextImpl,
  globalRegistry,
  tagParts,
  type MacroDefinition,
  buildStandaloneExtensionCall,
  type StandaloneExtensionInfo,
  ExpressionMacro,
  TaggedTemplateMacroDef,
  TypeMacro,
  TS9001,
  TS9228,
  acceptsError,
  globalResolutionScope,
  isInOptedOutScope,
  bindingOf,
  isSyntheticNode,
  preserveSourceMap,
  getProgramTypeRewrites,
  forEachTypeWithin,
  getMemberRewrites,
  getTypeRewriteForType,
  getModuleExportSymbols,
  type TypeRewriteEntry,
  type ConstructorRewrite,
  type MethodInlinePattern,
  extractTypeArgumentsContent,
  cloneWithoutComments,
  rewrittenArgumentCount,
  eraseTo,
  skipErasures,
  type KeptImport,
  TypeclassRefSet,
  type TypeclassRef,
  type TypeArguments,
  linkedType,
  recordProjectRead,
  sourceTextOf,
  getOrCreateWeak,
} from "@typesugar/core";

import { getLabelBinding, statementFitsLabelMacro } from "./label-activation.js";
import { createMacroErrorExpression, type VisitFn } from "./transformer-utils.js";
import { ensureTypeRewriteProviders } from "./type-rewrite-providers.js";
import { moduleSpecifierFor, whyUnreachable, type Unreachable } from "./module-specifier.js";
import { extensionImportEnv, startsMacroChain } from "./import-resolution.js";
import { generatedScopesOf } from "./generated-scope.js";
import { chainsOf, type TypeOf } from "./optional-chain.js";
// Circular with method-sugar.ts (which imports buildInstanceReferenceExpression
// from here); both bindings are only used at call time.
import { derivesMethod, returnedByMethod, rewrittenSugarCall } from "./method-sugar.js";
import {
  emitOperatorSyntaxNotActivatedHint,
  findInactiveOperatorMatch,
  mayNeedOperatorActivationHint,
} from "./operator-activation.js";

// ---------------------------------------------------------------------------
// Callback types for cross-cutting concerns
// ---------------------------------------------------------------------------

export type ResolveMacroFn = (
  node: ts.Node,
  macroName: string,
  kind: MacroDefinition["kind"]
) => MacroDefinition | undefined;

export type ResolveExtensionFn = (
  node: ts.CallExpression,
  methodName: string,
  receiverType: ts.Type,
  /**
   * Where the import's binding must be in scope: by default the call
   * itself; the file (its top level) to find an import a local shadows at
   * the call.
   */
  scopeAt?: ts.Node
) => StandaloneExtensionInfo | undefined;

// ---------------------------------------------------------------------------
// Tagged template expansion
// ---------------------------------------------------------------------------

export function tryExpandTaggedTemplate(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  node: ts.TaggedTemplateExpression
): ts.Expression | undefined {
  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "macros")) {
    return undefined;
  }

  const tag = tagParts(node.tag);
  if (!tag) return undefined;

  const tagName = tag.base.text;

  const taggedMacro = resolveMacroFromSymbol(tag.base, tagName, "tagged-template") as
    | TaggedTemplateMacroDef
    | undefined;
  // `sql.member` is not `sql`: only a macro that asks for its members gets them.
  if (tag.member && !taggedMacro?.memberTags) return undefined;
  if (taggedMacro) {
    if (verbose) {
      console.log(`[typesugar] Expanding tagged template macro: ${tagName}`);
    }

    try {
      if (taggedMacro.validate && !taggedMacro.validate(ctx, node)) {
        ctx.reportError(node, `Tagged template validation failed for '${tagName}'`);
        return createMacroErrorExpression(
          ctx.factory,
          `typesugar: tagged template '${tagName}' validation failed`
        );
      }

      const result = ctx.hygiene.withScope(() => taggedMacro.expand(ctx, node));
      if (result === (node as ts.Node)) {
        return ts.visitEachChild(node, visit, ctx.transformContext) as ts.Expression;
      }
      const visited = ts.visitNode(result, visit) as ts.Expression;
      return preserveSourceMap(visited, node);
    } catch (error) {
      ctx.reportError(node, `Tagged template macro expansion failed: ${error}`);
      return createMacroErrorExpression(
        ctx.factory,
        `typesugar: tagged template '${tagName}' expansion failed: ${error}`
      );
    }
  }

  const exprMacro = resolveMacroFromSymbol(node.tag, tagName, "expression") as
    | ExpressionMacro
    | undefined;
  if (!exprMacro) return undefined;

  if (verbose) {
    console.log(`[typesugar] Expanding tagged template via expression macro: ${tagName}`);
  }

  try {
    const result = ctx.hygiene.withScope(() =>
      exprMacro.expand(ctx, node as unknown as ts.CallExpression, [
        node.template as unknown as ts.Expression,
      ])
    );
    if (result === (node as unknown as ts.Expression)) {
      return ts.visitEachChild(node, visit, ctx.transformContext) as ts.Expression;
    }
    const visited = ts.visitNode(result, visit) as ts.Expression;
    return preserveSourceMap(visited, node);
  } catch (error) {
    ctx.reportError(node, `Tagged template macro expansion failed: ${error}`);
    return createMacroErrorExpression(
      ctx.factory,
      `typesugar: tagged template '${tagName}' expansion failed: ${error}`
    );
  }
}

// ---------------------------------------------------------------------------
// Type macro expansion
// ---------------------------------------------------------------------------

export function tryExpandTypeMacro(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  node: ts.TypeReferenceNode
): ts.TypeNode | undefined {
  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "macros")) {
    return undefined;
  }

  let macroName: string | undefined;
  let identNode: ts.Node | undefined;

  if (ts.isIdentifier(node.typeName)) {
    macroName = node.typeName.text;
    identNode = node.typeName;
  } else if (ts.isQualifiedName(node.typeName)) {
    if (
      ts.isIdentifier(node.typeName.left) &&
      (node.typeName.left.text === "typesugar" || node.typeName.left.text === "typemacro")
    ) {
      macroName = node.typeName.right.text;
      identNode = node.typeName;
    }
  }

  if (!macroName || !identNode) return undefined;

  const macro = resolveMacroFromSymbol(identNode, macroName, "type") as TypeMacro | undefined;
  if (!macro) return undefined;

  if (verbose) {
    console.log(`[typesugar] Expanding type macro: ${macroName}`);
  }

  try {
    const typeArgs = node.typeArguments ? Array.from(node.typeArguments) : [];
    const result = ctx.hygiene.withScope(() => macro.expand(ctx, node, typeArgs));
    if (result === (node as ts.Node)) {
      return ts.visitEachChild(node, visit, ctx.transformContext) as ts.TypeNode;
    }
    const visited = ts.visitNode(result, visit) as ts.TypeNode;
    return preserveSourceMap(visited, node);
  } catch (error) {
    ctx.reportError(node, `Type macro expansion failed: ${error}`);
    return ts.visitEachChild(node, visit, ctx.transformContext) as ts.TypeNode;
  }
}

// ---------------------------------------------------------------------------
// Extension method rewriting
// ---------------------------------------------------------------------------

/**
 * Shared guards for both the type-rewrite-registry path
 * (`tryRewriteOpaqueMethodCall`, checked first) and the standalone-extension
 * path (`tryRewriteExtensionMethod`, checked second): an opted-out file or a
 * macro-producing receiver call must skip both. Legacy's `tryRewriteExtensionMethod`
 * checked these once, internally, before trying its type-rewrite-registry
 * sub-step then its extension fallback in the SAME function body; the split
 * into two top-level dispatch functions here means each must run this guard
 * on its own turn, but factoring it out keeps a change to either guard from
 * silently applying to only one of the two paths.
 */
function checkMethodCallDispatchGuards(
  ctx: MacroContextImpl,
  resolveMacroFromSymbol: ResolveMacroFn,
  node: ts.CallExpression
):
  | { propAccess: ts.PropertyAccessExpression; methodName: string; receiver: ts.Expression }
  | undefined {
  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "extensions")) {
    return undefined;
  }

  const propAccess = node.expression as ts.PropertyAccessExpression;
  const methodName = propAccess.name.text;
  const receiver = propAccess.expression;
  // `super` is no value: a function can't be given it.
  if (receiver.kind === ts.SyntaxKind.SuperKeyword) return undefined;

  const resolve = (callee: ts.Expression, name: string): MacroDefinition | undefined =>
    resolveMacroFromSymbol(callee, name, "expression");
  if (startsMacroChain(ctx, receiver, resolve)) return undefined;

  return { propAccess, methodName, receiver };
}

export function tryRewriteExtensionMethod(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression,
  /**
   * Told about each extension call the rewrite emits through one of the
   * file's imports (PEP-064's unused-tag warning); not registry rewrites.
   */
  onRewrite?: (ext: StandaloneExtensionInfo) => void
): ts.Expression | undefined {
  const { text: methodName } = (node.expression as ts.PropertyAccessExpression).name;
  if (!mayHaveExtension(ctx, methodName)) return undefined;
  const guarded = checkMethodCallDispatchGuards(ctx, resolveMacroFromSymbol, node);
  if (!guarded) return undefined;
  const { receiver } = guarded;

  let receiverType = receiverTypeAt(ctx, node as MethodCall);
  let recovered: KnownType | undefined;

  // `(1).to(5).reversed().toArray()`: the receiver `(1).to(5).reversed()` is
  // itself an extension call on a type with no such member (Range is a plain
  // interface, not a global augmentation), so the checker types it as an
  // error. Recover its type from the extension it will be rewritten to --
  // also through a variable it initialises (`const r = ...; r.toArray()`).
  if (!ctx.isTypeReliable(receiverType)) {
    const found = sugaredReceiverTypeOf(ctx, resolveExtensionFromImports, node as MethodCall);
    if (!found.type) {
      reportUnknownReceiver(ctx, resolveExtensionFromImports, node, receiverType, found);
      return undefined;
    }
    receiverType = found.type;
    recovered = found;
  }

  const receiverText = ts.isIdentifier(receiver) ? receiver.text : null;
  /**
   * An import's member called on that import itself (`X.m()` → `X.m(X)`) is never a rewrite. A
   * method that an instance offers is for the lookup of `summon` (method-sugar.ts).
   */
  const notOwnQualifier = (ext: StandaloneExtensionInfo | undefined) =>
    ext && !ext.offers && !(receiverText && ext.qualifier === receiverText) ? ext : undefined;

  // This file's own `@extension` declarations, checked by identity at the
  // call (CLAUDE.md "Resolving things a macro just generated": derived from
  // the declarations as written, so transform order doesn't matter). They
  // come before imports, as a same-file declaration would shadow an import.
  const localExt = resolveLocalExtension(ctx, node, methodName, receiverType);
  // Through an import (not a same-file declaration): the qualifier, if any, is that
  // import's binding, which is what PEP-064's unused-tag warning counts.
  const importExt = localExt
    ? undefined
    : notOwnQualifier(resolveExtensionFromImports(node, methodName, receiverType));

  // `extend(x).m()` with no typeclass instance fell back to `x.m()` and
  // asked for an extension explicitly. When a parameter or local named like
  // the extension shadows it at the call (so neither lookup above found it),
  // the extension declared or imported at the top level is still the one
  // meant: it is called through a protected alias below, rather than leaving
  // `x.m()`, which fails at run time with no diagnostic (PR #119 review).
  let shadowedExt: StandaloneExtensionInfo | undefined;
  let shadowedViaImport = false;
  if (!localExt && !importExt && isExtendFallbackCall(node)) {
    shadowedExt = resolveLocalExtension(ctx, node, methodName, receiverType, ctx.sourceFile);
    if (!shadowedExt) {
      shadowedExt = notOwnQualifier(
        resolveExtensionFromImports(node, methodName, receiverType, ctx.sourceFile)
      );
      shadowedViaImport = shadowedExt !== undefined;
    }
  }

  // It also replaces a member the receiver's type already has (a `declare
  // global` stub, Range's own `step` field).
  const standaloneExt = localExt ?? importExt ?? shadowedExt;
  const viaImport = importExt !== undefined || shadowedViaImport;
  const shadowed = shadowedExt !== undefined;

  if (!standaloneExt) {
    return undefined;
  }
  if (recovered && !shadowed) {
    warnOtherExtension(ctx, node, methodName, recovered, standaloneExt);
  }

  if (verbose) {
    const qual = standaloneExt.qualifier
      ? `${standaloneExt.qualifier}.${standaloneExt.methodName}`
      : standaloneExt.methodName;
    const typeName = ctx.typeChecker.typeToString(receiverType);
    console.log(
      `[typesugar] Rewriting standalone extension: ${typeName}.${methodName}() → ${qual}(...)`
    );
  }

  // remove-in 0.7.0: this, with TS9054
  if (!isExtendFallbackCall(node)) {
    const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;
    const value = { type: receiverType, expression: receiver };
    const argumentCount = rewrittenArgumentCount(node);
    const use = { method: methodName, receiver: value, at, argumentCount };
    reportExtensionCall(ctx, use);
  }

  const { qualifier } = standaloneExt;
  const functionName = qualifier === undefined ? methodName : `${qualifier}.${methodName}`;
  reportUnfilledImplicit(ctx, node, functionName, () =>
    signaturesOf(ctx, node, standaloneExt, receiverType, shadowed)
  );

  const keepChain = (): void =>
    chainsOf(ctx).keep(node, typeOfExpression(ctx, resolveExtensionFromImports));
  let rewritten: ts.CallExpression;
  if (shadowed) {
    const rootName = standaloneExt.qualifier ?? standaloneExt.methodName;
    const root = ctx.referenceModuleBinding(rootName, node);
    if (!root) {
      ctx.reportError(
        node,
        `extend(...).${methodName}(): the extension '${rootName}' is shadowed here by a ` +
          `local of the same name, and typesugar could not reference it another way. ` +
          `Rename the local.`
      );
      return undefined;
    }
    const callee = standaloneExt.qualifier
      ? ctx.factory.createPropertyAccessExpression(root, standaloneExt.methodName)
      : root;
    rewritten = ctx.factory.createCallExpression(callee, undefined, [
      receiver,
      ...Array.from(node.arguments),
    ]);
  } else {
    rewritten = buildStandaloneExtensionCall(
      ctx.factory,
      standaloneExt,
      receiver,
      Array.from(node.arguments)
    );
  }

  try {
    keepChain();
    const visited = ts.visitNode(rewritten, visit) as ts.Expression;
    if (viaImport) onRewrite?.(standaloneExt);
    return preserveSourceMap(visited, node);
  } catch (error) {
    ctx.reportError(node, `Extension method rewrite failed: ${error}`);
    // Not undefined: the parts would be visited again, and in a chain that is too long for the stack
    // that is twice as often for each call.
    return node;
  }
}

/** Which signatures of the extension `ext` can `node`, called on a `receiverType`, be a call of? */
function signaturesOf(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  ext: StandaloneExtensionInfo,
  receiverType: ts.Type,
  isShadowed: boolean
): readonly ts.Signature[] | undefined {
  const { typeChecker: checker, sourceFile } = ctx;
  // A call that a macro made is none that the checker can be asked about (CLAUDE.md).
  const call = ts.getParseTreeNode(node) ?? node;
  const location = isShadowed || !isProgramNode(call) ? sourceFile : call;
  const symbol = extensionSymbol(checker, ext, location);
  if (!symbol) return undefined;
  const provider = checker.getTypeOfSymbolAtLocation(symbol, location);
  if (isProgramNode(node)) {
    const site = extensionCallSite(node as MethodCall);
    return extensionCallSignatures(checker, site, ext, provider, receiverType);
  }
  const member = ext.qualifier === undefined ? undefined : provider.getProperty(ext.methodName);
  const type = member ? checker.getTypeOfSymbolAtLocation(member, location) : provider;
  return type.getCallSignatures();
}

/**
 * Report a call written as a method that leaves an `= implicit()` parameter, or passes what
 * isn't an instance. Which instance goes
 * there is for what TypeScript infers for the call of the function, and `node` isn't one: in all
 * that a program can be asked about, function-calls.ts has written it as one before. Without the
 * error it would be left out, and the call fail when it runs.
 */
function reportUnfilledImplicit(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  functionName: string,
  signatures: () => readonly ts.Signature[] | undefined
): void {
  if (!programHasImplicits(ctx)) return;
  const { typeChecker: checker } = ctx;
  const found = signatures()?.filter((signature) => takesInstance(checker, signature)) ?? [];
  if (found.length === 0) return;
  const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;
  const { expression: receiver, name } = node.expression as ts.PropertyAccessExpression;
  const values = [receiver, ...node.arguments];
  const [left] = found.flatMap((signature) => implicitLeft(checker, signature, 1, node) ?? []);
  if (!left) return reportUndefinedInstances(ctx, at, found[0].getDeclaration(), values);
  // The function call has no type to go by then either.
  const isUnknown =
    isProgramNode(receiver) && !ctx.isTypeReliable(checker.getTypeAtLocation(receiver));
  // A macro may have made some of it.
  const text = values.every(isProgramNode) && values.map((value) => sourceTextOf(value)).join(", ");
  ctx.reportError(
    at,
    `'.${name.text}()' leaves '${left.getText()}' ` +
      `of '${functionName}' to be filled, and for a call written as a method it isn't known here ` +
      `with what. ` +
      (isUnknown
        ? `Give the value before the '.' a variable of its own, with a type annotation.`
        : `Write ${text ? `'${functionName}(${text})'` : `a call of '${functionName}'`}.`)
  );
}

/**
 * Warn when another extension than the `chosen` one may be meant by `node`, whose
 * `receiver` was recovered from sugar and has a type that doesn't say everything:
 * `[1, 2].mapAll(inc).total()` is called on a `B[]`, and with a number for `B`, a
 * `total(self: number[])` declared in the file comes before an imported
 * `total<A>(self: readonly A[])`. A warning, as the chosen one fits as well.
 */
function warnOtherExtension(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  methodName: string,
  receiver: KnownType,
  chosen: StandaloneExtensionInfo
): void {
  const location = isProgramNode(node) ? node : (ts.getParseTreeNode(node) ?? ctx.sourceFile);
  const count = rewrittenArgumentCount(node);
  const { typeChecker: checker } = ctx;
  const env = extensionImportEnv(ctx);
  // `any` would accept every one of them.
  const isKnown = ({ type }: Value): boolean => ctx.isTypeReliable(type);
  type Match = ImportedExtensionMatch | LocalExtensionMatch;
  /** The one that a receiver of `type` is for, in the order of the rewrite: this file's own first. */
  const extensionFor = ({ type, parameters }: Value): Match | undefined => {
    const standsFor: TypeArguments = {
      get(parameter) {
        const known = parameters?.get(parameter);
        // Without `undefined`: `T & Tag` has none of it.
        return known?.every(isKnown)
          ? known.map(({ type }) => checker.getNonNullableType(type))
          : undefined;
      },
    };
    const typed = { ...env, standsFor };
    const { match } = chooseExtensionMatch(
      findLocalExtensionMatches(typed, location, methodName, type, count)
    );
    if (match) return match;
    const imported = findImportedExtensionMatches(typed, methodName, type, count);
    return chooseExtensionMatch(
      imported.filter(({ ext }) => isImportExtensionInScopeAt(checker, location, ext))
    ).match;
  };
  const { couldBe = [receiver], isDirect } = receiver;
  const others = [extensionFor(receiver), ...couldBe.filter(isKnown).map(extensionFor)];
  /** All that have the name, for a receiver of any type. */
  const named: readonly Match[] = [
    ...findLocalExtensionMatches(env, location, methodName, checker.getAnyType(), count),
    ...findImportedExtensionMatches(env, methodName, checker.getAnyType(), count),
  ];
  // Nothing says of a value that isn't read that it is not for one of the others.
  if (!isDirect && !couldBe.every((value) => isRead(checker, value))) others.push(...named);
  const isChosen = ({ ext, target }: Match): boolean =>
    ext.qualifier === chosen.qualifier ||
    // One function under two names: `import { chunk }` and `import * as R`.
    named.some((own) => {
      const isSame = own.target && target && sameExtensionTarget(own.target, target);
      return isSame && own.ext.qualifier === chosen.qualifier;
    });
  const other = others.find((match) => match && !isChosen(match))?.ext;
  if (!other) return;
  const nameOf = ({ qualifier }: StandaloneExtensionInfo): string =>
    qualifier ? `${qualifier}.${methodName}` : methodName;
  ctx.reportWarning(
    node,
    `Ambiguous extension method '${methodName}': typesugar calls '${nameOf(chosen)}', but it can't ` +
      `tell all of the type of the value ('${ctx.typeChecker.typeToString(receiver.type)}'), and ` +
      `'${nameOf(other)}' may be the one that is meant. Give the value a type annotation, or call ` +
      `the one you mean as a function.`
  );
}

/**
 * Report `recv.method(...)` when nothing rewrote it and its receiver is
 * itself sugar the checker could not type (`users.sortBy(f).nosuch()`,
 * `const s = users.sortBy(f); s.nosuch()`). The checker types such a receiver
 * as an error, so it reports no TS2339 for the call, and the call would be
 * emitted as written: a TypeError at run time with no diagnostic (remeda case
 * study F6). Call it only after every method-call rewrite has declined.
 *
 * An error when the receiver's type was recovered from the sugar it is
 * rewritten to and lacks `method`; a warning when that type doesn't say
 * ({@link warnUnknownReceiver}, which `tryRewriteExtensionMethod` calls when no
 * type was recovered). Original (parsed) nodes only (CLAUDE.md).
 */
export function reportUnrewrittenSugaredReceiverCall(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression
): void {
  if (isSyntheticNode(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const receiver = node.expression.expression;
  if (!mayBeBuiltOnSugar(ctx, receiver)) return;
  const methodName = node.expression.name.text;
  const checker = ctx.typeChecker;
  let written: ts.Type;
  try {
    written = checker.getTypeAtLocation(receiver);
  } catch {
    return;
  }
  if (ctx.isTypeReliable(written)) return;
  const { type, couldBe, isDirect } = sugaredReceiverTypeOf(
    ctx,
    resolveExtensionFromImports,
    node as MethodCall
  );
  if (!type) return;
  let has = hasMethod(checker, type, methodName);
  // `users.firstOf()!`: the type is what the value is at least.
  if (has === "no" && !isDirect && couldBe) has = "unknown";
  if (has === "unknown") {
    const found = { unknown: receiver, mayHaveOwn: true };
    reportUnknownReceiver(ctx, resolveExtensionFromImports, node, written, found);
  }
  if (has !== "no") return;
  ctx.reportError(
    node,
    `'${methodName}' is not a method of '${checker.typeToString(type)}', the type typesugar ` +
      `infers for this receiver, and no imported extension '${methodName}' accepts it, so the call ` +
      `would fail at run time. Call it as a function (${methodName}(receiver, ...)) or give the ` +
      `receiver a type annotation.`
  );
}

/**
 * Report `node`, the `x.method()` that is left of `extend(x).method()` when no instance and no
 * extension is found, unless `x` has the method itself: the call fails when it runs. TypeScript's
 * error for it is hidden, as only typesugar knows which methods there are after `extend()`. A
 * method of `x` that doesn't fit the call is an error of TypeScript's. Call it only after every
 * method-call rewrite has declined without an error.
 */
export function reportNothingExtends(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression
): void {
  const { expression: receiver, name } = node.expression as ts.PropertyAccessExpression;
  const { typeChecker: checker } = ctx;
  const method = name.text;
  // The call as written: `node` can be a new one, which starts before its comments and line breaks.
  const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;
  let value: ts.Expression = receiver;
  // `extend(a ?? b).m()` is `(a ?? b).m()` by now.
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  const text = isProgramNode(value) ? sourceTextOf(value) : "...";
  const call = `extend(${text}).${method}()`;
  // The checker can't be asked about a value that a macro made (CLAUDE.md).
  const type = isProgramNode(value)
    ? typeOfExpression(ctx, resolveExtensionFromImports)(value)
    : undefined;
  if (!type || !ctx.isTypeReliable(type)) {
    ctx.reportError(
      at,
      `${call}: typesugar can't tell the type of the value, so it can't choose the instance or the ` +
        `extension that '${method}' is of. Give the value a variable of its own, with a type ` +
        `annotation, or call the function that you mean. If the value has a method '${method}' ` +
        `itself, call that without extend().`
    );
    return;
  }
  // A property that is no function is an error of TypeScript's, and a `declare global` stub is only
  // there for the types. `null` and `undefined` have no methods, so the rest of the type is asked.
  const present = checker.getNonNullableType(type);
  const isMaybe = present !== type;
  const own = present.getProperty(method);
  const hasOwn = own
    ? !isGlobalAugmentationStub(own)
    : mayHaveMethodEntry(checker, present, method);
  if (hasOwn) {
    if (isMaybe) {
      const on = ts.isLeftHandSideExpression(value) ? text : `(${text})`;
      const [args, moreArgs] = node.arguments.length > 0 ? ["…", ", …"] : ["", ""];
      ctx.reportError(
        at,
        `${call}: the value has a '${method}' itself, and may be null or undefined. extend() is for ` +
          `what a typeclass or an extension gives: write \`${on}?.${method}(${args})\` for the ` +
          `value's own, or \`${method}(${text}${moreArgs})\` for a function '${method}'.`
      );
    }
    return;
  }
  const typeText = checker.typeToString(type);
  // Any file can declare a typeclass with this method, also one that no import leads to.
  recordProjectRead();
  // Two modules can each declare a `Show`: the message says the name once.
  const names = getTypeclassesDeclaringMethod(ctx.program, method).map((c) => c.typeclass.name);
  const typeclasses = [...new Set(names)];
  const missing =
    typeclasses.length > 0
      ? `there is no ${typeclasses.join(" or ")} instance for it in scope and no extension ` +
        `'${method}' that takes it`
      : `there is no extension '${method}' in scope that takes it`;
  ctx.reportError(
    at,
    `${call}: '${typeText}' has no method '${method}', and ${missing}, so the call would fail when ` +
      `it runs. ` +
      (isMaybe ? `If it is the null or undefined in the type, check the value first. ` : "") +
      `Import the instance or the extension that you mean` +
      (typeclasses.length > 0
        ? `, or declare the instance (@derive(${typeclasses[0]}) on the type, or @impl).`
        : `.`)
  );
}

/**
 * Could a call in what `expression` is built on be rewritten? Read from the code as written, so that
 * a receiver's type is only asked for where it may be one.
 */
function mayBeBuiltOnSugar(ctx: MacroContextImpl, expression: ts.Expression): boolean {
  const initializerOf = (name: ts.Identifier) => untypedInitializer(bindingOf(name));
  for (const part of builtOn(expression, initializerOf)) {
    if (extendedValue(ctx.typeChecker, part)) return true;
    if (isMethodCall(part)) {
      const { text: method } = part.expression.name;
      if (mayHaveExtension(ctx, method) || activatedCandidates(ctx, method).length > 0) return true;
    }
    // Something of another file, or whose declaration the file alone doesn't tell.
    if (ts.isIdentifier(part) && !bindingOf(part)) return true;
  }
  return false;
}

/** Could an extension of the file, its own or an imported one, be meant by a method `name`? */
export const mayHaveExtension = (ctx: MacroContextImpl, name: string): boolean =>
  mayHaveExtensionNamed(ctx.sourceFile, name, { checker: ctx.typeChecker, program: ctx.program });

/**
 * Report that `node` (`recv.method(...)`) stays a method call because the type of
 * its receiver can't be told, when an extension of that name is in scope: the
 * call may be meant for it, and TypeScript says nothing about a method of an
 * error type.
 *
 * An error when sugar is the reason that there is no type (`isMadeWithSugar`) and
 * nothing is known of the value: the call fails when it runs, most likely. It is a
 * warning when the value may well have the method itself, and for a value without a
 * type that sugar didn't make. Of those, only a same-file extension counts: an import
 * named after a common method (`map`) would make a warning of every value that is
 * declared `any` or that an untyped module gave.
 *
 * Nothing is said of a name that arrays, strings and the like have a method of
 * (`map`, `values`): most likely, the value is one of those. That isn't so where imported
 * extensions alone made the value and one of them takes the type that they `declared`.
 */
function reportUnknownReceiver(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression,
  receiverType: ts.Type,
  /** The part of the receiver that has no type. */
  { unknown, isAny, mayHaveOwn, declared }: Partial<Exclude<SugaredType, KnownType>>
): void {
  // Always an error, which `reportNothingExtends` reports.
  if (isExtendFallbackCall(node)) return;
  const { expression: receiver, name } = node.expression as ts.PropertyAccessExpression;
  const checker = ctx.typeChecker;
  const env = extensionImportEnv(ctx);
  const isSugar = (): boolean => {
    if (!unknown || isAny || isSyntheticNode(node)) return false;
    const isRewritten = (call: MethodCall, type: ts.Type): boolean =>
      call.getSourceFile() === ctx.sourceFile
        ? rewrittenCall(ctx, resolveExtensionFromImports, call, type) !== undefined
        : // By that file's own imports, which are not looked up here: TypeScript knows the receiver
          // and no such method of it. That is sugar, or an error reported there.
          !hasOwnMethod(checker, type, call.expression.name.text);
    return isMadeWithSugar(checker, unknown, isRewritten);
  };
  const isImported = (): boolean =>
    findImportedExtensionMatches(env, name.text, receiverType, rewrittenArgumentCount(node)).some(
      ({ ext }) => isImportExtensionInScopeAt(checker, node, ext)
    );
  let isError = false;
  try {
    // Without the method that the value may have, the extension would be called.
    const isMeant =
      declared &&
      rewrittenExtensionCall(ctx, resolveExtensionFromImports, node as MethodCall, declared);
    if (!isMeant && isBuiltInMethod(checker, name.text)) return;
    const isLocal = mayHaveLocalExtension(ctx.sourceFile, name.text, env);
    if (!isLocal && (isSyntheticNode(node) || !isImported())) return;
    const isMade = isSugar();
    if (!isLocal && !isMade) return;
    isError = isMade && !mayHaveOwn;
  } catch (error) {
    ctx.reportWarning(
      node,
      `typesugar could not check whether '.${name.text}()' is an extension call (${error}).`
    );
    return;
  }
  const text = ts.isIdentifier(receiver) ? `'${receiver.text}'` : "the value it is called on";
  const message =
    `typesugar can't tell the type of ${text}, so it left '.${name.text}()' as it is instead of ` +
    `calling the extension '${name.text}'. That fails at run time unless the value has its ` +
    `own '${name.text}'. Fix the type errors reported for it, if there are any. Otherwise give it a ` +
    `type annotation, which settles that, or call the extension as a function if you know that the ` +
    `value has no '${name.text}' of its own.`;
  if (isError) ctx.reportError(node, message);
  else ctx.reportWarning(node, message);
}

/**
 * Do values of `type` have `methodName`? The inferred type may be an
 * erased generic return (`eraseGenericReturnType`): remeda's `First<T>`
 * erases to `unknown`, though at run time it is the element, which may well
 * have the method (`names.first()?.toUpperCase()`). So `null`/`undefined`
 * are set aside (optional chaining), and the answer is "yes" when any member of
 * a union has the method, and otherwise "unknown" when one is a type that says
 * nothing about its members (`unknown`, `object`, `{}`, a type parameter or
 * other deferred type). Without `strictNullChecks`, `let worker = null` is
 * `any` and `getNonNullableType` leaves the `null` it starts with: that says
 * nothing of what it holds later.
 */
function hasMethod(
  checker: ts.TypeChecker,
  type: ts.Type,
  methodName: string
): "yes" | "no" | "unknown" {
  const target = checker.getNonNullableType(type);
  const parts = target.isUnion() ? target.types : [target];
  const unknowable =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Never |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.NonPrimitive |
    ts.TypeFlags.Instantiable;
  const answers = parts.map((part) => {
    const apparent = checker.getApparentType(part);
    // Not `mayHaveMethod`: that something else is no function is an error of TypeScript's.
    if (apparent.getProperty(methodName) || mayHaveMethodEntry(checker, part, methodName))
      return "yes";
    const isEmpty =
      (apparent.flags & ts.TypeFlags.Object) !== 0 &&
      apparent.getProperties().length === 0 &&
      apparent.getCallSignatures().length === 0 &&
      apparent.getConstructSignatures().length === 0 &&
      checker.getIndexInfosOfType(apparent).length === 0;
    return part.flags & unknowable || isEmpty ? "unknown" : "no";
  });
  if (answers.includes("yes")) return "yes";
  return answers.length === 0 || answers.includes("unknown") ? "unknown" : "no";
}

/** The types recovered in a file, which hold for all of its transform. */
const sugaredTypes = new WeakMap<MacroContextImpl, SugaredTypeHost["found"]>();

/**
 * The type the receiver of `call` WILL have once typesugar's sugar is rewritten,
 * for one the checker could not type (an error type): an extension call or
 * typeclass method-sugar call (`p.clone()`), what is built on one (`.length`,
 * `[0]`, a method the result has), or an identifier bound by an un-annotated
 * `const`/`let` whose initializer is one (`const r3 = (0).to(100).step(10);
 * r3.toArray()`, docs authoring #1 / start #3). Not when it can't be told, or
 * when the receiver may have the method itself. The walk is `sugaredType`,
 * which `check` shares.
 *
 * Only ORIGINAL (parsed) nodes are inspected (CLAUDE.md): the receiver and the
 * variable's declaration both come from the program the checker was built
 * from, never from a synthesized rewrite. This reads declarations, not a
 * registry, so it has no same-pass-visibility concern.
 */
export function sugaredReceiverTypeOf(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  call: MethodCall
): SugaredType {
  return sugaredReceiverType(sugaredTypeHost(ctx, resolveExtensionFromImports), call);
}

function sugaredTypeHost(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn
): SugaredTypeHost {
  let found = sugaredTypes.get(ctx);
  if (!found) sugaredTypes.set(ctx, (found = new Map()));
  return {
    checker: ctx.typeChecker,
    options: ctx.program.getCompilerOptions(),
    warn: (node, message) => ctx.reportWarning(node, message),
    rewrittenCall: (call, receiverType) =>
      rewrittenCall(ctx, resolveExtensionFromImports, call, receiverType),
    found,
  };
}

/** What TypeScript says that `call` is called on, without what a `?.` before it takes out. */
export function receiverTypeAt(ctx: MacroContextImpl, call: MethodCall): ts.Type {
  const { typeChecker: checker } = ctx;
  const { expression: access } = call;
  let receiver: ts.Expression = access.expression;
  // `extend(v as T).m()` is `(v as T).m()` by now, with parentheses that the program doesn't have.
  while (ts.isParenthesizedExpression(receiver) && !isProgramNode(receiver)) {
    receiver = receiver.expression;
  }
  return linkedType(checker, access, checker.getTypeAtLocation(receiver));
}

/** The type of an expression of the source, one that is made with sugar too. */
export function typeOfExpression(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn
): TypeOf {
  return (e) => sugaredType(sugaredTypeHost(ctx, resolveExtensionFromImports), e).type;
}

/** What becomes of `call`, by the same choices as the rewrite of the call itself makes. */
function rewrittenCall(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  call: MethodCall,
  receiverType: ts.Type
): RewrittenCall | undefined {
  const extended = rewrittenExtendCall(ctx, call);
  if (extended) return extended;
  const extension = rewrittenExtensionCall(ctx, resolveExtensionFromImports, call, receiverType);
  if (!extension) return rewrittenSugarCall(ctx, call, receiverType);
  // Which of the two `extend(p).show()` calls, where a function `show` is in scope too, depends on
  // whether the instance is there yet: it isn't above the `@derive(Show)` of a type in a function.
  const { expression: receiver, name } = call.expression;
  const isExtend = extendedValue(ctx.typeChecker, receiver) !== undefined;
  return isExtend && derivesMethod(ctx, receiverType, name.text) ? {} : extension;
}

/**
 * What the `extend` macro makes of `extend(value).method()`, where it calls the method of an instance.
 * What that returns is known for one that is imported by name, as after `value.method()`.
 */
function rewrittenExtendCall(ctx: MacroContextImpl, call: MethodCall): RewrittenCall | undefined {
  const { typeChecker: checker } = ctx;
  const { expression: extended, name } = call.expression;
  const value = extendedValue(checker, extended);
  if (!value) return undefined;
  const receiver = { type: checker.getTypeAtLocation(value), expression: value };
  const use = { method: name.text, receiver, at: call, isExtend: true };
  const [found, another] = instancesForMethod(ctx, use);
  if (another) return {};
  return found && callOfInstance(ctx, call, found, checker.getBaseTypeOfLiteralType(found.type));
}

/** What a call of a method of `instance` is, for a value of type `type`. */
function callOfInstance(
  ctx: MacroContextImpl,
  call: MethodCall,
  instance: MethodInstance,
  type: ts.Type
): RewrittenCall {
  const { typeChecker: checker } = ctx;
  const { name } = call.expression;
  if (!hasMethodInstance(instance)) return {};
  const { origin, localName: qualifier } = constantOf(instance) ?? {};
  if (!qualifier || !origin || !ts.isVariableDeclaration(origin)) {
    return { type: returnedByMethod(ctx, instance.typeclass, name.text, type) };
  }
  return {
    signatures: extensionCallSignatures(
      checker,
      extensionCallSite(call),
      { methodName: name.text, forType: "", qualifier },
      checker.getTypeAtLocation(origin),
      type
    ),
  };
}

/**
 * The result type of `call` (`inner.method(args)`) when `method` resolves to an
 * extension for `receiverType`, declared in this file or imported, as the
 * rewrite picks it: the extension function's return type.
 *
 * Only real (parsed) nodes are handed to the checker (CLAUDE.md): this runs
 * on the ORIGINAL receiver before any rewrite, never on a synthesized call.
 * Generic extension signatures are not instantiated (the public checker API
 * cannot infer them): their return type keeps its type parameters, which is
 * enough to resolve the next extension in a chain.
 */
function rewrittenExtensionCall(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  call: MethodCall,
  receiverType: ts.Type
): RewrittenCall | undefined {
  const checker = ctx.typeChecker;
  const methodName = call.expression.name.text;
  // The rewrite passes the receiver plus the call's arguments, so only an
  // overload taking that many can be the one TypeScript picks: remeda's
  // purried functions declare the data-last overload first (remeda
  // case study F6).
  const argumentCount = rewrittenArgumentCount(call);
  // Not `resolveLocalExtension`, which reports: the call's own rewrite does that.
  const { match } = chooseExtensionMatch(
    findLocalExtensionMatches(
      extensionImportEnv(ctx),
      call,
      methodName,
      receiverType,
      argumentCount
    )
  );
  const ext = match?.ext ?? resolveExtensionFromImports(call, methodName, receiverType);
  if (!ext) return undefined;
  if (ext.offers) {
    const receiver = { type: receiverType, expression: call.expression.expression };
    const use = { method: methodName, receiver, at: call, offers: ext.offers };
    const [instance, another] = instancesForMethod(ctx, use);
    if (!instance) return undefined;
    if (another) return {};
    // The import's own signatures say as much, if the instance is for the same type.
    const constant = constantOf(instance);
    if (constant?.localName !== ext.qualifier) {
      return callOfInstance(ctx, call, instance, instance.type);
    }
  }
  const sym = extensionSymbol(checker, ext, call);
  if (!sym) return undefined;
  // The overload choice is shared with the ExtensionImport rule.
  const providerType = checker.getTypeOfSymbolAtLocation(sym, call);
  return {
    signatures: extensionCallSignatures(
      checker,
      extensionCallSite(call),
      ext,
      providerType,
      receiverType
    ),
    isLocal: match !== undefined,
  };
}

/** What a call at `location` reaches the extension `ext` by: the function, or what it is a member of. */
function extensionSymbol(
  checker: ts.TypeChecker,
  ext: StandaloneExtensionInfo,
  location: ts.Node
): ts.Symbol | undefined {
  const rootName = ext.qualifier ?? ext.methodName;
  // `Alias` too: an import binding is an alias symbol, which a plain
  // `Value` scope query leaves out.
  const symbol = checker.resolveName(
    rootName,
    location,
    ts.SymbolFlags.Value | ts.SymbolFlags.Alias,
    false
  );
  return symbol && skipAlias(checker, symbol);
}

/**
 * The same-file `@extension` declaration (`findLocalExtensionMatches`, shared
 * with the ExtensionMethodCall suppression rule) that provides
 * `.methodName()` for `receiverType` at `node`. When several do, the call is an
 * error that names them, as it is for imports (`chooseExtensionMatch`).
 */
function resolveLocalExtension(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  methodName: string,
  receiverType: ts.Type,
  /** Where the declaration must be in scope; by default the call. */
  scopeAt?: ts.Node
): StandaloneExtensionInfo | undefined {
  if (
    !mayHaveLocalExtension(ctx.sourceFile, methodName, {
      checker: ctx.typeChecker,
      program: ctx.program,
    })
  )
    return undefined;
  // The scope is the call's own: a call rebuilt by `factory.update*`
  // (`extend(x).m()`'s fallback) is asked at the parse-tree call it came
  // from, so a parameter or local of the extension's name there shadows it,
  // as for the imports (PR #119 review). Only a call a macro built from
  // scratch, with no parse-tree node, falls back to the file's top level
  // (CLAUDE.md: don't hand a synthetic node to the checker).
  const parsed = ts.getParseTreeNode(node);
  const location: ts.Node =
    scopeAt ??
    (isProgramNode(node) ? node : parsed && isProgramNode(parsed) ? parsed : ctx.sourceFile);
  const matches = findLocalExtensionMatches(
    extensionImportEnv(ctx),
    location,
    methodName,
    receiverType,
    rewrittenArgumentCount(node)
  );
  const { match, ambiguous } = chooseExtensionMatch(matches);
  if (ambiguous) {
    const names = matches.map(({ ext }) =>
      ext.qualifier ? `${ext.qualifier}.${methodName}` : methodName
    );
    // `this` in a class prints as "this", which names no type.
    const type =
      receiverType.isTypeParameter() && receiverType.symbol.flags & ts.SymbolFlags.Class
        ? ctx.typeChecker.getDeclaredTypeOfSymbol(receiverType.symbol)
        : ctx.typeChecker.getBaseTypeOfLiteralType(receiverType);
    ctx.reportError(
      node,
      `Ambiguous extension method '${methodName}' for type ` +
        `'${ctx.typeChecker.typeToString(type)}'. Several extensions declared in this file ` +
        `match:\n${names.map((name) => `  - ${name}`).join("\n")}\n` +
        `Call the one you mean by name (${names[0]}(...)), or make only one of them an extension.`
    );
    return match?.ext;
  }
  const declaration = match?.declaration.declaration;
  if (
    match?.ext.qualifier !== undefined &&
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    parsed &&
    isProgramNode(parsed) &&
    runsBeforeInitialized(ctx, parsed, declaration)
  ) {
    const { qualifier } = match.ext;
    ctx.reportError(
      node,
      `.${methodName}() is \`${qualifier}.${methodName}(...)\`, and it runs before '${qualifier}' ` +
        `is initialized. Move the @extension object '${qualifier}' above this call.`
    );
  }
  return match?.ext;
}

/**
 * Does `call` run before the module-level `const` `declaration` has its value,
 * as far as the syntax decides it? TypeScript reports that (TS2448) only where
 * the name is written, and in `(5).double()` it isn't.
 *
 * It does when it is above the declaration and runs with the module's own
 * statements: not in a function, unless one called on the spot, and not in an
 * instance member of a class, unless one instantiated on the spot. A class's
 * computed names and decorators run where the class is. A callback
 * (`xs.map((n) => n.double())`) and a function called by name may run early or
 * late, so they are not reported: `companionAssignedBefore` counts both as
 * early, which is right for its hint but would make this error a false one.
 * A comprehension (`seq: { … } yield: …`) counts as a callback too: its expansion
 * puts the continuation in one, and all but the first bind of `seq:`. The binds
 * that do run early name the object in the expanded code, so TypeScript reports them.
 */
function runsBeforeInitialized(
  ctx: MacroContextImpl,
  call: ts.Node,
  declaration: ts.VariableDeclaration
): boolean {
  if (call.pos >= declaration.end || isAmbient(declaration)) return false;
  for (let n = call.parent; n; n = n.parent) {
    if (ts.isDecorator(n)) n = ts.findAncestor(n, ts.isClassLike) ?? n;
    else if (ts.isComputedPropertyName(n)) n = n.parent;
    else if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      // An async function's body may go on after an `await`; a generator's hasn't begun.
      const later = !!n.asteriskToken || !!n.modifiers?.length;
      if (!isLabelValueWrapper(n) && (later || !isCalledOnTheSpot(n))) return false;
    } else if (ts.isConstructorDeclaration(n) || isInstanceField(n)) {
      if (!isCalledOnTheSpot(n.parent)) return false;
    } else if (ts.isFunctionLike(n)) return false;
    else if (ts.isLabeledStatement(n) && isInComprehension(ctx, n)) return false;
  }
  return true;
}

/**
 * Is `node` the block or the continuation of a comprehension: a block macro
 * that takes a continuation (`yield:`), by what the file's imports bind its
 * label to?
 */
function isInComprehension(ctx: MacroContextImpl, node: ts.LabeledStatement): boolean {
  const continuationsOf = (statement: ts.Statement | undefined): readonly string[] => {
    if (!statement || !ts.isLabeledStatement(statement)) return [];
    const macro = getLabelBinding(ctx, statement.label.text)?.macro;
    return macro?.kind === "labeled-block" && statementFitsLabelMacro(statement.statement, macro)
      ? (macro.continuationLabels ?? [])
      : [];
  };
  if (continuationsOf(node).length > 0) return true;
  const { parent } = node;
  if (!ts.isSourceFile(parent) && !ts.isBlock(parent) && !ts.isModuleBlock(parent)) return false;
  const previous = parent.statements[parent.statements.indexOf(node) - 1];
  return continuationsOf(previous).includes(node.label.text);
}

/** `(() => …)()` or `new (class { … })()`. */
function isCalledOnTheSpot(node: ts.Node): boolean {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent } = node;
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node;
}

function isInstanceField(node: ts.Node): boolean {
  return (
    ts.isPropertyDeclaration(node) && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static)
  );
}

/** Declared with `declare`, or in something that is: its value exists before the file runs. */
function isAmbient(node: ts.Node): boolean {
  return !!ts.findAncestor(
    node,
    (n) =>
      ts.canHaveModifiers(n) &&
      !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
  );
}

// ---------------------------------------------------------------------------
// HKT transformation
// ---------------------------------------------------------------------------

export function tryTransformHKTDeclaration(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration
): ts.InterfaceDeclaration | ts.TypeAliasDeclaration | undefined {
  const typeParams = node.typeParameters;
  if (!typeParams) return undefined;

  let hasKA = false;
  for (const param of typeParams) {
    if (isKindAnnotation(param)) {
      hasKA = true;
      break;
    }
  }

  if (!hasKA) return undefined;

  if (verbose) {
    const name = node.name?.text ?? "Anonymous";
    console.log(`[typesugar] Transforming HKT declaration: ${name}`);
  }

  try {
    const transformed = transformHKTDeclaration(ctx, node);
    const visited = ts.visitEachChild(transformed, visit, ctx.transformContext) as
      | ts.InterfaceDeclaration
      | ts.TypeAliasDeclaration;
    return preserveSourceMap(visited, node);
  } catch (error) {
    ctx.reportError(node, `HKT transformation failed: ${error}`);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Operator rewriting entry point (PEP-052: import-scoped, registry-free)
// ---------------------------------------------------------------------------

/**
 * Whether operator rewriting is opted out at `node`: the whole file
 * (`"use no typesugar"`), the documented `operators` feature
 * (`"use no typesugar operators"`, `// @ts-no-typesugar operators`), or the
 * `extensions` feature, which gated operator rewriting before the `operators`
 * feature was honored here and is kept so existing opt-outs keep working.
 */
function isOperatorRewriteOptedOut(ctx: MacroContextImpl, node: ts.Node): boolean {
  return (
    isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "operators") ||
    isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "extensions")
  );
}

/** The operator-chain typing's hooks (`@typesugar/macros` operator-chain-types) for this file. */
function chainHooks(ctx: MacroContextImpl): OperatorChainHooks {
  return {
    optedOut: (node) => isOperatorRewriteOptedOut(ctx, node),
    warn: (node, message) => ctx.reportWarning(node, message),
  };
}

/** The typeclasses whose operators `fileName` activated by an import, or declares. */
function activatedOperatorTypeclasses(fileName: string): TypeclassRefSet {
  const activated = globalResolutionScope.getActivatedOperatorSyntax(fileName);
  const defined = globalResolutionScope.getDefinedTypeclasses(fileName);
  return defined.size === 0 ? activated : new TypeclassRefSet([...activated, ...defined]);
}

/** The type `a * b` has once a typeclass's operator replaced it, if one does. */
export function rewrittenOperatorType(
  ctx: MacroContextImpl,
  e: ts.Expression
): ts.Type | undefined {
  // What another file activated isn't known here.
  if (isProgramNode(e) && e.getSourceFile().fileName !== ctx.sourceFile.fileName) return undefined;
  const activated = activatedOperatorTypeclasses(ctx.sourceFile.fileName);
  return rewrittenOperandType(ctx, e, activated, chainHooks(ctx));
}

export function tryRewriteTypeclassOperator(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  node: ts.BinaryExpression
): ts.Expression | undefined {
  // Skip synthetic nodes (from macro-generated code) — the checker can crash.
  if (isSyntheticNode(node)) return undefined;
  // An operand that is itself `a + b`, `a < b`, ... is typed number, bigint,
  // string, boolean or any by TypeScript's own rules, never an instance type,
  // so it can't dispatch (nor need a TS9804 hint). Decided without the
  // checker: its type of a binary expression is not cached, so asking for it
  // re-checks the whole subtree, and doing that at every level of
  // `1 + 1 + ... + 1` made a 10,000-term line take tens of minutes. Checked
  // first: the opt-out and activation checks below walk up the node's
  // ancestors, which at every level of a long chain is quadratic.
  // The exception is an operand that is itself a typeclass operator whose
  // method returns the instance type (`a + b` → `add(a, b): A`): `a + b + c`
  // dispatches on that type (rewrittenOperandType, memoized per node, so a
  // long chain is walked once).
  const sfn = ctx.sourceFile.fileName;
  // PEP-052 activation gate: rewrite only if the file activated a typeclass that
  // maps this operator (imported `@syntax-operators` marker or in-file `@typeclass`).
  const activatedForOps = activatedOperatorTypeclasses(sfn);
  let chainType: ts.Type | undefined;
  if (isPrimitiveTypedBinary(node.left)) {
    if (activatedForOps.size === 0) return undefined;
    chainType = rewrittenOperandType(ctx, node.left, activatedForOps, chainHooks(ctx));
    if (!chainType) return undefined;
  }
  // A literal left operand (`1 + n`, `"a" + s`) is primitive by the language's
  // own rules: it never dispatches, nor needs a TS9804 hint. Decided without
  // the checker, so plain arithmetic in a file that activated nothing costs
  // no checker call (the hint pre-check below is true in any program that
  // declares an `@op` typeclass, activated in this file or not).
  if (isPrimitiveLiteralExpr(node.left)) return undefined;
  if (isOperatorRewriteOptedOut(ctx, node)) return undefined;

  const opString = getOperatorString(node.operatorToken.kind);
  if (!opString) return undefined;

  const candidates =
    activatedForOps.size === 0 ? [] : getOperatorCandidates(ctx.program, activatedForOps, opString);
  // TS9804: a typeclass that is NOT activated here may map this operator. Only
  // the program's cached typeclass index is consulted at this point; the
  // instance lookup waits until the operand type is known to be non-primitive.
  const mayHint = mayNeedOperatorActivationHint(ctx, node, opString, "binary", activatedForOps);
  if (candidates.length === 0 && !mayHint) return undefined;

  if (isNullOrUndefinedExpr(node.right) || isNullOrUndefinedExpr(node.left)) return undefined;

  if (isSyntheticNode(node.left) || isSyntheticNode(node.right)) return undefined;

  const operandTypeFailed = (error: unknown): undefined => {
    ctx.reportWarning(
      node,
      candidates.length > 0
        ? `typesugar skipped typeclass operator rewrite of '${opString}': ` +
            `the operand types could not be resolved (${error}).`
        : `typesugar could not check whether '${opString}' needs a typeclass ` +
            `operator-syntax import: the operand types could not be resolved (${error}).`
    );
    return undefined;
  };

  // The left operand first: the right one is only needed when the left can
  // dispatch (so a right-nested chain isn't re-checked at each level either).
  // A const bound to a rewritten operator (`const p = a * b`, typed number by
  // TypeScript) has the rewritten type too.
  let leftType: ts.Type;
  try {
    leftType =
      chainType ??
      (ts.isIdentifier(node.left)
        ? rewrittenOperandType(ctx, node.left, activatedForOps, chainHooks(ctx))
        : undefined) ??
      ctx.typeChecker.getTypeAtLocation(node.left);
  } catch (error) {
    return operandTypeFailed(error);
  }
  if ((leftType.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0) return undefined;

  // An operand whose type admits null/undefined (`P | undefined`, visible
  // under strictNullChecks): the instance is resolved for the non-null type,
  // and a comparison keeps the native result when that operand is nullish at
  // run time (see buildNullSafeComparison), instead of passing it to the
  // instance, which would throw. Decided by the type's flags, not its text.
  const nullableLeft = admitsNullish(leftType);
  try {
    if (nullableLeft) leftType = ctx.typeChecker.getNonNullableType(leftType);
  } catch (error) {
    return operandTypeFailed(error);
  }
  // Primitive by the type's flags, not its printed name (CLAUDE.md "by identity").
  // Checked before printing the type, which only messages need.
  if (isPrimitiveByFlags(leftType)) {
    return undefined;
  }
  let typeName: string;
  try {
    typeName = ctx.typeChecker.typeToString(leftType);
  } catch (error) {
    return operandTypeFailed(error);
  }

  // The right operand may be a rewritten operator too (`a + b * 2`: `b * 2`
  // becomes `scale(b, 2)`, a V, though TypeScript types it number): its type
  // is the one the rewrite gives it, as for the left (rewrittenOperandType).
  let rightType: ts.Type;
  try {
    const rightChain = rewrittenOperandType(ctx, node.right, activatedForOps, chainHooks(ctx));
    rightType = rightChain ?? ctx.typeChecker.getTypeAtLocation(node.right);
  } catch (error) {
    return operandTypeFailed(error);
  }
  if ((rightType.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0) return undefined;
  const nullableRight = admitsNullish(rightType);
  try {
    if (nullableRight) rightType = ctx.typeChecker.getNonNullableType(rightType);
  } catch (error) {
    return operandTypeFailed(error);
  }

  // The operand's type at the operator may be NARROWED (`const s: Shape =
  // { kind: "c", r: 1 }` makes `s` the "c" variant): the operands' declared
  // types are tried too, the same ones the diagnostic filter tries
  // (declaredDispatchTypes, operator-chain-types.ts).
  let dispatchTypes: ts.Type[] | undefined;
  const typesToTry = (): ts.Type[] =>
    (dispatchTypes ??= declaredDispatchTypes(ctx, node, leftType, rightType, chainHooks(ctx)));
  /** No activated typeclass rewrote this: warn if an inactive one would have. */
  const hintIfInactiveMatch = (): undefined => {
    if (!mayHint) return undefined;
    let inactive: { typeclass: TypeclassRef; method: string } | undefined;
    try {
      for (const operandType of [leftType, ...typesToTry()]) {
        inactive = findInactiveOperatorMatch(ctx, {
          operator: opString,
          arity: "binary",
          activated: activatedForOps,
          operandType,
          rightType,
        });
        if (inactive) break;
      }
    } catch (error) {
      ctx.reportWarning(
        node,
        `typesugar could not check whether '${opString}' on '${typeName}' needs a ` +
          `typeclass operator-syntax import (${error}).`
      );
      return undefined;
    }
    if (inactive) {
      emitOperatorSyntaxNotActivatedHint(ctx, node.operatorToken, opString, typeName, inactive);
    }
    return undefined;
  };

  // Resolve an instance for the operand type from scope (no global registry).
  let matched:
    | {
        typeclass: TypeclassRef;
        method: string;
        rightOperandIsSelf: boolean;
        resolved: ResolvedInstance;
      }
    | undefined;
  for (const candidate of candidates) {
    // `node` as the use site: a companion of a type declared below the
    // operator in this file is found from its `@derive` annotation.
    let result = resolveOperatorInstance(ctx, candidate.typeclass, leftType, node);
    if (!result) {
      for (const t of typesToTry()) {
        result = resolveOperatorInstance(ctx, candidate.typeclass, t, node);
        if (result) break;
      }
    }
    if (!result) continue;
    if (result.kind === "ambiguous") {
      ctx.reportError(
        node,
        `Ambiguous ${candidate.typeclass.name} instance for type '${typeName}': ` +
          `${result.candidates.map((c) => c.exportName).join(", ")}. ` +
          `Import exactly one instance to disambiguate.`
      );
      return undefined;
    }
    if (matched) {
      ctx.reportError(
        node,
        `Ambiguous operator '${opString}' for type '${typeName}': both ` +
          `${matched.typeclass.name}.${matched.method} and ` +
          `${candidate.typeclass.name}.${candidate.method} apply. ` +
          `Use explicit method calls to disambiguate.`
      );
      return undefined;
    }
    matched = {
      typeclass: candidate.typeclass,
      method: candidate.method,
      rightOperandIsSelf: candidate.rightOperandIsSelf,
      resolved: result,
    };
  }

  // remove-in 0.7.0: this and its calls, with TS9054
  const reportChange = (): void =>
    reportOtherUse(ctx, node.operatorToken, node, {
      text: opString,
      candidates,
      types: [leftType, ...typesToTry()],
      ...nativeComparison(node),
      fits: (candidate, { forType }) =>
        !candidates[candidate].rightOperandIsSelf ||
        ctx.typeChecker.isTypeAssignableTo(rightType, forType),
    });
  if (!matched) {
    if (
      reportDerivedWithoutInstance(ctx, node, opString, typeName, candidates, [
        leftType,
        ...typesToTry(),
      ])
    ) {
      return undefined;
    }
    const use = `'${opString}' on '${typeName}'`;
    const types = [leftType, ...typesToTry()];
    if (reportNearInstance(ctx, node.operatorToken, use, candidates, types, node)) return undefined;
    reportChange();
    return hintIfInactiveMatch();
  }

  // The instance was resolved from the LEFT operand only. For a method whose
  // right parameter is the typeclass's type parameter (`add(a: A, b: A)`), the
  // right operand must be the instance type too: `v + 5` must not become
  // `add(v, 5)` (which inlines to `5..x`). Leave it native and say why.
  if (matched.rightOperandIsSelf) {
    let rightOk = true;
    try {
      rightOk = ctx.typeChecker.isTypeAssignableTo(rightType, matched.resolved.forType);
    } catch (error) {
      ctx.reportWarning(
        node,
        `typesugar skipped typeclass operator rewrite of '${opString}': ` +
          `the right operand's type could not be checked (${error}).`
      );
      return undefined;
    }
    if (!rightOk) {
      const rightName = ctx.typeChecker.typeToString(
        ctx.typeChecker.getBaseTypeOfLiteralType(rightType)
      );
      ctx.reportError(
        node,
        `Operator '${opString}' on '${typeName}' dispatches to ` +
          `${matched.typeclass.name}.${matched.method}, whose right operand must also be ` +
          `'${matched.resolved.forTypeString || typeName}', but it is '${rightName}'. ` +
          `The expression was left as a native '${opString}'. Convert the right operand, ` +
          `or call the instance method explicitly.`
      );
      return undefined;
    }
  }

  reportChange();
  if (verbose) {
    console.log(
      `[typesugar] Rewriting operator: ${typeName} ${opString} → ` +
        `${matched.typeclass.name}.${matched.method}()`
    );
  }

  const factory = ctx.factory;
  const left = ts.visitNode(node.left, visit) as ts.Expression;
  const right = ts.visitNode(node.right, visit) as ts.Expression;

  // Emit instanceRef.method(left, right). The export name may be a companion path
  // (e.g. "Point.Eq"). If the instance was resolved via a cross-module scan
  // (not local scope), ensure its base name is actually imported -- otherwise
  // the emitted reference can be dangling. Uses the identifier ensureImport
  // returns (which may be a conflict-safe alias) rather than a fresh one.
  const instName = matched.resolved.exportName;
  let importedIdentifier: ts.Identifier | undefined;
  if (matched.resolved.importSpecifier && matched.resolved.source !== "local-scope") {
    const importName = instName.includes(".") ? instName.split(".")[0] : instName;
    importedIdentifier = ctx.ensureImport(importName, matched.resolved.importSpecifier);
  }
  const instanceRef = buildInstanceReferenceExpression(factory, instName, importedIdentifier);
  const methodAccess = factory.createPropertyAccessExpression(instanceRef, matched.method);
  if ((nullableLeft || nullableRight) && COMPARISON_OPERATORS.has(node.operatorToken.kind)) {
    return preserveSourceMap(
      buildNullSafeComparison(
        ctx,
        node.operatorToken.kind as ts.BinaryOperator,
        methodAccess,
        cloneWithoutComments(left),
        cloneWithoutComments(right),
        nullableLeft,
        nullableRight
      ),
      node
    );
  }
  const rewritten = factory.createCallExpression(methodAccess, undefined, [
    cloneWithoutComments(left),
    cloneWithoutComments(right),
  ]);
  return preserveSourceMap(rewritten, node);
}

/**
 * An activated operator found no instance for an operand whose type DECLARES
 * `@derive(TC)` for the operator's typeclass (`a === b` on a `Box<number>`
 * where `@derive(Eq) interface Box<T>`): left alone, the operator would stay
 * JavaScript's own (a reference comparison for objects) on a type whose author
 * asked for TC's, silently, while `summon<TC<...>>()` reports TS9001. Report
 * the same TS9001 here, at the operator. Which type is decided by identity
 * (CLAUDE.md "Deciding what a type is"): the operand type's own symbol and its
 * declarations' `@derive` annotations, never its printed name. Returns
 * whether it reported.
 */
function reportDerivedWithoutInstance(
  ctx: MacroContextImpl,
  node: ts.BinaryExpression,
  opString: string,
  typeName: string,
  candidates: ReadonlyArray<{ typeclass: TypeclassRef }>,
  operandTypes: readonly ts.Type[]
): boolean {
  for (const t of operandTypes) {
    const sym = t.aliasSymbol ?? t.symbol;
    for (const decl of sym?.declarations ?? []) {
      if (
        !ts.isInterfaceDeclaration(decl) &&
        !ts.isClassDeclaration(decl) &&
        !ts.isTypeAliasDeclaration(decl)
      ) {
        continue;
      }
      // Which typeclass each `@derive` argument names, resolved at the
      // declaration and compared by identity (PEP-060 item 13); `member` is the
      // derive as written, the companion's member name.
      let derive: { name: string; typeclass: TypeclassRef } | undefined;
      for (const d of derivedTypeclassesOf(ctx.typeChecker, decl, ctx.program, (name, error) =>
        ctx.reportWarning(
          decl,
          `typesugar could not resolve the typeclass '${name}' of a @derive with the type ` +
            `checker (${error instanceof Error ? error.message : String(error)}); it is not ` +
            `checked for '${opString}'.`
        )
      )) {
        const c = candidates.find((c) => sameTypeclassRef(c.typeclass, d.typeclass));
        if (c) {
          derive = { name: d.name, typeclass: c.typeclass };
          break;
        }
      }
      if (!derive) continue;
      const tc = derive.typeclass.name;
      const member = derive.name;
      const declName = decl.name?.text ?? sym!.name;
      const generic = (decl.typeParameters?.length ?? 0) > 0;
      // The companion exists, but is declared below this module-top-level
      // use, which runs before it is assigned (companionAssignedBefore).
      const below =
        !generic && !companionAssignedBefore(node, decl, ctx.typeChecker, scanWarnings(ctx));
      ctx
        .diagnostic(TS9001)
        .at(node.operatorToken)
        .withArgs({ typeclass: tc, type: typeName })
        .note(
          below
            ? `'${opString}' on '${typeName}' dispatches to ${tc}: '${declName}' declares ` +
                `@derive(${member}), but its companion ${declName}.${member} is declared below this ` +
                `line, and this can run before that (at module top level, in a function ` +
                `called or passed to a call above it, or while a class above it is defined: ` +
                `a static initializer or block, a computed name, a decorator), when it isn't ` +
                `assigned yet. It was ` +
                `left as JavaScript's own '${opString}'.`
            : `'${opString}' on '${typeName}' dispatches to ${tc}: '${declName}' declares ` +
                `@derive(${member}), but no ${tc}<${typeName}> instance is in scope, so it was left ` +
                `as JavaScript's own '${opString}'.`
        )
        .help(
          below
            ? `Move the declaration of '${declName}' above this line, or use '${opString}' ` +
                `inside a function that is only called below it.`
            : generic
              ? `@derive on a generic type doesn't derive an instance for its instantiations yet. ` +
                `Declare one for this instantiation as a top-level const of a module of your own, ` +
                `\`derived<${tc}<${typeName}>>()\`, and import it here (or write it with @impl).`
              : `See the error at '${declName}''s @derive(${member}), or put a ${tc}<${typeName}> instance in scope.`
        )
        .emit();
      return true;
    }
  }
  return false;
}

// remove-in 0.7.0: this, with TS9054
/** What `===` and its kind do without an instance, and how to write that on purpose. */
function nativeComparison({ operatorToken, left, right }: ts.BinaryExpression): {
  native?: string;
  keep?: string;
} {
  const { kind } = operatorToken;
  const isNot =
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken;
  if (
    !isNot &&
    kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    kind !== ts.SyntaxKind.EqualsEqualsToken
  ) {
    return {};
  }
  const same = `${isNot ? "!" : ""}Object.is(${sourceTextOf(left)}, ${sourceTextOf(right)})`;
  return {
    native: "compares references",
    keep: `If it is meant to compare references, write ${same}`,
  };
}

/** Operators whose native result on a nullish operand is a boolean, never a throw. */
const COMPARISON_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

/**
 * Reading it again gives the same value with no effect: an identifier,
 * `this`, a literal, or a property-access chain on one of those (`this.p`,
 * `a.b.c`, not `a?.b`). Property reads are taken as stable the way
 * TypeScript's narrowing takes them (it narrows `this.p` by `this.p === o`);
 * a getter is read again, as it would be by code that tests and then uses it.
 * Anything else (a call, `new`, an index with a computed key) is evaluated
 * once by the arrow in {@link buildNullSafeComparison}.
 */
function isRereadable(e: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken) return isRereadable(e.expression);
  return (
    ts.isIdentifier(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    ts.isStringLiteral(e) ||
    ts.isNumericLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword
  );
}

/**
 * `l OP r` dispatched to `method(l, r)` when an operand's type admits
 * null/undefined, with the native result whenever an operand is nullish at
 * run time, in a shape that keeps TypeScript's narrowing (the expanded code
 * type-checks under `strict`, as `typesugar build --strict` checks it):
 *
 *   c === p   →   c === p || (c != null && P.Eq.equals(c, p))
 *   c !== p   →   c !== p && (c == null || P.Eq.notEquals(c, p))
 *   c < p     →   c != null && P.Ord.lessThan(c, p)
 *
 * (`==` / `!=` the same with the loose operator.) Equality: the leading native
 * comparison is the operator itself, so a nullish operand gets exactly its
 * native result, and in the branch where the whole is true (false for `!==`)
 * TypeScript narrows `c` as it narrowed the original `c === p`: by the native
 * disjunct, or by `c != null` in the other. The short-circuit on the native
 * result is sound for a lawful Eq: `===` implies equal (reflexivity), and
 * `!==` is decided by `notEquals` whenever both are values. Ordering: a
 * nullish operand gives false. Natively it is a coercion (`undefined < x` is
 * false, `null <= null` true) that TypeScript rejects under strictNullChecks
 * (TS18048), so no checked program relies on it; it never reaches the
 * instance, which would throw. Only the nullable operands are tested.
 *
 * Operands are evaluated in order, and once unless re-reading is free
 * ({@link isRereadable}): otherwise both are passed to an arrow,
 * `((l, r) => ...)(f(), g())`, whose parameters TypeScript types from the
 * arguments.
 */
function buildNullSafeComparison(
  ctx: MacroContextImpl,
  op: ts.BinaryOperator,
  method: ts.Expression,
  left: ts.Expression,
  right: ts.Expression,
  nullableLeft: boolean,
  nullableRight: boolean
): ts.Expression {
  const f = ctx.factory;
  const inline = isRereadable(left) && isRereadable(right);
  // The arrow's body references only its parameters and the instance, so a
  // parameter needs only to differ from the instance reference's root name.
  let root: ts.Expression = method;
  while (ts.isPropertyAccessExpression(root)) root = root.expression;
  const taken = ts.isIdentifier(root) ? root.text : "";
  const param = (base: string) => (base === taken ? `${base}_` : base);
  const lName = inline ? undefined : param("l");
  const rName = inline ? undefined : param("r");
  const l = (): ts.Expression => (lName ? f.createIdentifier(lName) : cloneWithoutComments(left));
  const r = (): ts.Expression => (rName ? f.createIdentifier(rName) : cloneWithoutComments(right));
  const and = (a: ts.Expression, b: ts.Expression) =>
    f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b);
  const or = (a: ts.Expression, b: ts.Expression) =>
    f.createBinaryExpression(a, ts.SyntaxKind.BarBarToken, b);
  const nullTest = (e: ts.Expression, isNull: boolean) =>
    f.createBinaryExpression(
      e,
      isNull ? ts.SyntaxKind.EqualsEqualsToken : ts.SyntaxKind.ExclamationEqualsToken,
      f.createNull()
    );
  /** The nullable operands' tests: `l != null`, ... (`l == null` with `isNull`). */
  const tests = (isNull: boolean): ts.Expression[] => [
    ...(nullableLeft ? [nullTest(l(), isNull)] : []),
    ...(nullableRight ? [nullTest(r(), isNull)] : []),
  ];
  const call = () => f.createCallExpression(method, undefined, [l(), r()]);
  const native = () => f.createBinaryExpression(l(), op, r());
  let body: ts.Expression;
  switch (op) {
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsToken:
      // l === r || (l != null && r != null && method(l, r))
      body = or(native(), f.createParenthesizedExpression([...tests(false), call()].reduce(and)));
      break;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      // l !== r && (l == null || r == null || method(l, r))
      body = and(native(), f.createParenthesizedExpression([...tests(true), call()].reduce(or)));
      break;
    default:
      // l != null && r != null && method(l, r)
      body = [...tests(false), call()].reduce(and);
  }
  if (inline) return f.createParenthesizedExpression(body);
  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    [
      f.createParameterDeclaration(undefined, undefined, lName!),
      f.createParameterDeclaration(undefined, undefined, rName!),
    ],
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    body
  );
  return f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, [left, right]);
}

/** Prefix-unary operator tokens that `@op` on a one-parameter method can map. */
function getPrefixUnaryOperatorString(kind: ts.SyntaxKind): string | undefined {
  switch (kind) {
    case ts.SyntaxKind.MinusToken:
      return "-";
    case ts.SyntaxKind.PlusToken:
      return "+";
    case ts.SyntaxKind.ExclamationToken:
      return "!";
    case ts.SyntaxKind.TildeToken:
      return "~";
    default:
      return undefined;
  }
}

/**
 * A literal whose type is primitive by the language's own rules (a number,
 * bigint, string or template literal, `true`/`false`), parentheses looked
 * through: syntax alone says it can't be an instance type.
 */
function isPrimitiveLiteralExpr(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return (
    ts.isNumericLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    ts.isTemplateExpression(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword
  );
}

/**
 * Prefix-unary counterpart of {@link tryRewriteTypeclassOperator}: `-v` →
 * `instance.negate(v)` when an activated typeclass declares `@op -` on a
 * ONE-parameter method (`negate(a: A): A`) and an instance for the operand's
 * type is in scope. Same activation gate, primitive/nullish guards and
 * instance resolution as the binary form; `++`/`--` are never dispatched.
 */
export function tryRewriteTypeclassUnaryOperator(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  node: ts.PrefixUnaryExpression
): ts.Expression | undefined {
  if (isSyntheticNode(node) || isSyntheticNode(node.operand)) return undefined;
  if (isOperatorRewriteOptedOut(ctx, node)) return undefined;

  const opString = getPrefixUnaryOperatorString(node.operator);
  if (!opString) return undefined;

  const sfn = ctx.sourceFile.fileName;
  const activatedForOps = activatedOperatorTypeclasses(sfn);

  const candidates =
    activatedForOps.size === 0
      ? []
      : getOperatorCandidates(ctx.program, activatedForOps, opString, "unary");
  // TS9804 pre-check (index only, no checker call) — see the binary form.
  const mayHint = mayNeedOperatorActivationHint(ctx, node, opString, "unary", activatedForOps);
  if (candidates.length === 0 && !mayHint) return undefined;
  if (isNullOrUndefinedExpr(node.operand)) return undefined;
  // A literal operand (`-1`, `!true`) is primitive: no checker call (see the binary form).
  if (isPrimitiveLiteralExpr(node.operand)) return undefined;

  let operandType: ts.Type;
  try {
    operandType = ctx.typeChecker.getTypeAtLocation(node.operand);
  } catch (error) {
    ctx.reportWarning(
      node,
      candidates.length > 0
        ? `typesugar skipped typeclass operator rewrite of unary '${opString}': ` +
            `the operand type could not be resolved (${error}).`
        : `typesugar could not check whether unary '${opString}' needs a typeclass ` +
            `operator-syntax import: the operand type could not be resolved (${error}).`
    );
    return undefined;
  }
  if ((operandType.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0) return undefined;
  // By flags, as for the binary form: a literal operand (`-1`, `!true`) is
  // primitive too, which the printed name of its base type only matched
  // for some primitives.
  if (isPrimitiveByFlags(operandType)) return undefined;
  let typeName: string;
  try {
    typeName = ctx.typeChecker.typeToString(operandType);
  } catch (error) {
    ctx.reportWarning(
      node,
      candidates.length > 0
        ? `typesugar skipped typeclass operator rewrite of unary '${opString}': ` +
            `the operand type could not be resolved (${error}).`
        : `typesugar could not check whether unary '${opString}' needs a typeclass ` +
            `operator-syntax import: the operand type could not be resolved (${error}).`
    );
    return undefined;
  }

  let matched: { typeclass: TypeclassRef; method: string; resolved: ResolvedInstance } | undefined;
  for (const candidate of candidates) {
    // A type parameter's dictionary in scope (generic code); else the
    // instance for the operand's type, as before (no use site).
    const result =
      (operandType.flags & ts.TypeFlags.TypeParameter
        ? resolveDictionaryInScope(ctx, candidate.typeclass, operandType, node)
        : undefined) ?? resolveInstance(ctx, candidate.typeclass, operandType);
    if (!result) continue;
    if (result.kind === "ambiguous") {
      ctx.reportError(
        node,
        `Ambiguous ${candidate.typeclass.name} instance for type '${typeName}': ` +
          `${result.candidates.map((c) => c.exportName).join(", ")}. ` +
          `Import exactly one instance to disambiguate.`
      );
      return undefined;
    }
    if (matched) {
      ctx.reportError(
        node,
        `Ambiguous unary operator '${opString}' for type '${typeName}': both ` +
          `${matched.typeclass.name}.${matched.method} and ` +
          `${candidate.typeclass.name}.${candidate.method} apply. ` +
          `Use explicit method calls to disambiguate.`
      );
      return undefined;
    }
    matched = { typeclass: candidate.typeclass, method: candidate.method, resolved: result };
  }
  // remove-in 0.7.0: this and its calls, with TS9054
  const reportChange = (): void =>
    reportOtherUse(ctx, node, node, { text: opString, candidates, types: [operandType] });
  if (!matched) {
    const use = `'${opString}' on '${typeName}'`;
    if (reportNearInstance(ctx, node, use, candidates, [operandType])) return undefined;
    reportChange();
    if (!mayHint) return undefined;
    let inactive: { typeclass: TypeclassRef; method: string } | undefined;
    try {
      inactive = findInactiveOperatorMatch(ctx, {
        operator: opString,
        arity: "unary",
        activated: activatedForOps,
        operandType,
      });
    } catch (error) {
      ctx.reportWarning(
        node,
        `typesugar could not check whether unary '${opString}' on '${typeName}' needs a ` +
          `typeclass operator-syntax import (${error}).`
      );
      return undefined;
    }
    if (inactive) emitOperatorSyntaxNotActivatedHint(ctx, node, opString, typeName, inactive);
    return undefined;
  }

  reportChange();
  if (verbose) {
    console.log(
      `[typesugar] Rewriting unary operator: ${opString}${typeName} → ` +
        `${matched.typeclass.name}.${matched.method}()`
    );
  }

  const factory = ctx.factory;
  const operand = ts.visitNode(node.operand, visit) as ts.Expression;
  const instName = matched.resolved.exportName;
  let importedIdentifier: ts.Identifier | undefined;
  if (matched.resolved.importSpecifier && matched.resolved.source !== "local-scope") {
    const importName = instName.includes(".") ? instName.split(".")[0] : instName;
    importedIdentifier = ctx.ensureImport(importName, matched.resolved.importSpecifier);
  }
  const instanceRef = buildInstanceReferenceExpression(factory, instName, importedIdentifier);
  const rewritten = factory.createCallExpression(
    factory.createPropertyAccessExpression(instanceRef, matched.method),
    undefined,
    [cloneWithoutComments(operand)]
  );
  return preserveSourceMap(rewritten, node);
}

/**
 * Build the reference expression for a resolved companion/instance export name --
 * a dotted companion path (`"Point.Eq"`) becomes a property access on its base
 * (`Point.Eq`); a bare name (`"eqPoint"`) becomes a plain identifier.
 *
 * `baseIdentifier`, if provided, is used for the base of a dotted path (or as
 * the whole reference for a bare name) instead of a fresh identifier -- callers
 * that already resolved a hygienic (possibly aliased) identifier via
 * `ctx.ensureImport`/`ctx.safeRef` should pass it here so the emitted reference
 * matches whatever was actually imported.
 */
export function buildInstanceReferenceExpression(
  factory: ts.NodeFactory,
  instName: string,
  baseIdentifier?: ts.Identifier
): ts.Expression {
  const dotIndex = instName.indexOf(".");
  if (dotIndex === -1) {
    return baseIdentifier ?? factory.createIdentifier(instName);
  }
  const base = baseIdentifier ?? factory.createIdentifier(instName.slice(0, dotIndex));
  return factory.createPropertyAccessExpression(base, instName.slice(dotIndex + 1));
}

// ---------------------------------------------------------------------------
// @opaque type rewrite — method, constructor, and accessor erasure (PEP-012)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Declaration identity for @opaque / @adt type rewrites
// ---------------------------------------------------------------------------
//
// Lookup shape (CLAUDE.md "Resolving things a macro just generated"): NOT a
// live registry filled while the defining file expands (what this was before
// PEP-060 D2, and why a consumer transformed first saw nothing). Each lookup
// goes to @typesugar/core's per-Program index, which derives a type's rewrite
// from its declaration (the `@opaque`/`@adt` tag and companions, all in the
// source before any pass starts) and caches it by declaration node. A value's
// type, or a constructor reference, is resolved through the checker (following
// import aliases) to that declaration; names are used only as cheap
// pre-filters over the program's entries, never to pick one. A same-named but
// unrelated `function Some`, `enum { None }` or `class Option` therefore never
// matches, regardless of which files were transformed earlier.

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Strip a TS/JS (including `.d.ts`) extension from a normalized path. */
function stripScriptExtension(p: string): string {
  return p.replace(/\.d\.[cm]?ts$/, "").replace(/\.[cm]?[jt]sx?$/, "");
}

/** The program's type rewrites (the built-in providers registered first). */
/** The file that a rewrite is for: a macro context, or a file before any has one (function-calls.ts). */
export type RewriteScope = Pick<MacroContextImpl, "program" | "typeChecker" | "sourceFile">;

export function programTypeRewrites({
  program,
}: Pick<RewriteScope, "program">): readonly TypeRewriteEntry[] {
  ensureTypeRewriteProviders();
  return getProgramTypeRewrites(program);
}

/** Is the file being transformed the entry's own defining module (transparent scope)? */
export function isInDefiningModule(
  ctx: Pick<RewriteScope, "sourceFile">,
  entry: TypeRewriteEntry
): boolean {
  return (
    stripScriptExtension(normalizeSlashes(entry.declarationFile)) ===
    stripScriptExtension(normalizeSlashes(ctx.sourceFile.fileName))
  );
}

function skipAlias(checker: ts.TypeChecker, sym: ts.Symbol): ts.Symbol {
  if (sym.flags & ts.SymbolFlags.Alias) {
    const target = checker.getAliasedSymbol(sym);
    if (target) return target;
  }
  return sym;
}

/** A node that is part of the parsed program (safe to hand to the checker). */
export function isProgramNode(node: ts.Node): boolean {
  return !isSyntheticNode(node) && node.parent !== undefined;
}

/**
 * Resolve the symbol an identifier refers to, through import aliases.
 *
 * Real (parsed) nodes go to the checker directly. A macro-synthesized node is
 * outside the checker's contract (CLAUDE.md), so it is resolved by name
 * against the current file's top-level scope instead (imports + top-level
 * declarations) -- what generated code referencing `Some`/`None` binds to.
 * A checker failure is surfaced as a warning and treated as "no match".
 */
function resolveReferencedSymbol(
  ctx: MacroContextImpl,
  node: ts.Identifier,
  meaning: ts.SymbolFlags
): ts.Symbol | undefined {
  const checker = ctx.typeChecker;
  try {
    let sym: ts.Symbol | undefined;
    if (isProgramNode(node)) {
      sym =
        ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
    } else {
      const original = ts.getOriginalNode(node);
      if (original !== node && ts.isIdentifier(original) && isProgramNode(original)) {
        sym = checker.getSymbolAtLocation(original);
      } else {
        sym = checker.resolveName(node.text, ctx.sourceFile, meaning, false);
      }
    }
    return sym ? skipAlias(checker, sym) : undefined;
  } catch (error) {
    ctx.reportWarning(
      node,
      `typesugar skipped @opaque erasure of '${node.text}': its declaration could not be resolved (${error}).`
    );
    return undefined;
  }
}

/**
 * Find the rewrite describing `type`, by the declaration its (alias) symbol
 * resolves to -- never by `typeToString` text. Two unrelated types that share
 * a name (the user's `class Option` and `@typesugar/fp`'s `Option`) resolve to
 * different entries, or none; an alias or renamed import of an opaque type
 * resolves to the opaque declaration.
 */
function resolveTypeRewriteEntry(
  ctx: MacroContextImpl,
  type: ts.Type
): { entry: TypeRewriteEntry; typeName: string } | undefined {
  ensureTypeRewriteProviders();
  const found = getTypeRewriteForType(ctx.program, type);
  return found && { entry: found.entry, typeName: found.entry.typeName };
}

/** A constructor or constant of an opaque type, keyed by its declaration's symbol. */
interface ConstructorMatch {
  readonly entry: TypeRewriteEntry;
  readonly ctor: ConstructorRewrite;
}

/**
 * Per program: each entry's constructors, keyed by the symbol the declaring
 * module exports them as (through the checker, so an export list and
 * `export { SomeImpl as Some }` count), and the set of names a reference can
 * have before resolution (the cheap pre-filter). A cache keyed by declaration
 * identity, never a source of truth keyed by name (CLAUDE.md).
 */
interface ConstructorIndex {
  readonly entries: readonly TypeRewriteEntry[];
  readonly bySymbol: Map<ts.Symbol, ConstructorMatch>;
  readonly names: Set<string>;
}
const constructorIndexes = new WeakMap<ts.Program, ConstructorIndex>();

function constructorIndexFor(ctx: MacroContextImpl): ConstructorIndex {
  const entries = programTypeRewrites(ctx);
  const cached = constructorIndexes.get(ctx.program);
  if (cached && cached.entries === entries) return cached;
  const checker = ctx.typeChecker;
  const bySymbol = new Map<ts.Symbol, ConstructorMatch>();
  const names = new Set<string>();
  for (const entry of entries) {
    if (!entry.constructors || entry.constructors.size === 0) continue;
    for (const name of entry.constructors.keys()) names.add(name);
    const declaringFile = ctx.program.getSourceFile(entry.declarationFile);
    if (!declaringFile) continue;
    let exports: Map<string, ts.Symbol>;
    try {
      exports = getModuleExportSymbols(checker, declaringFile);
    } catch (error) {
      ctx.reportWarning(
        ctx.sourceFile,
        `typesugar skipped @opaque constructor erasure for '${entry.typeName}': the exports of ` +
          `${declaringFile.fileName} could not be read (${error}).`
      );
      continue;
    }
    for (const [name, ctor] of entry.constructors) {
      const symbol = exports.get(name);
      if (symbol && !bySymbol.has(symbol)) bySymbol.set(symbol, { entry, ctor });
    }
  }
  const index = { entries, bySymbol, names };
  constructorIndexes.set(ctx.program, index);
  return index;
}

/**
 * Per file: the local names that may refer to a constructor. The exported
 * names themselves, plus the local name of every import in this file that
 * resolves (through the checker, following re-exports) to a constructor's
 * symbol, so `import { Some as Just }` makes `Just` a candidate. Identity-safe:
 * a name outside this set can't resolve to a constructor's symbol except
 * through a local variable (`const J = Some`), which is a different symbol and
 * not a constructor reference anyway.
 */
const constructorNamesByFile = new WeakMap<
  ts.SourceFile,
  { index: ConstructorIndex; names: Set<string> }
>();

function constructorCandidateNames(ctx: MacroContextImpl, index: ConstructorIndex): Set<string> {
  const cached = constructorNamesByFile.get(ctx.sourceFile);
  if (cached && cached.index === index) return cached.names;
  const names = new Set(index.names);
  if (index.bySymbol.size > 0) {
    for (const stmt of ctx.sourceFile.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      const bindings = stmt.importClause?.namedBindings;
      const locals: ts.Identifier[] = [];
      if (stmt.importClause?.name) locals.push(stmt.importClause.name);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) locals.push(el.name);
      }
      for (const local of locals) {
        if (names.has(local.text) || !isProgramNode(local)) continue;
        try {
          const sym = ctx.typeChecker.getSymbolAtLocation(local);
          if (sym && index.bySymbol.has(skipAlias(ctx.typeChecker, sym))) names.add(local.text);
        } catch (error) {
          ctx.reportWarning(
            local,
            `typesugar could not resolve the import '${local.text}' while looking for @opaque ` +
              `constructors (${error}); a renamed constructor import may not be erased.`
          );
        }
      }
    }
  }
  constructorNamesByFile.set(ctx.sourceFile, { index, names });
  return names;
}

/**
 * Find the entry + rewrite rule for a constructor/constant reference
 * (`Some` in `Some(x)`, `None`, `Just` after `import { Some as Just }`).
 * Cheap pre-filter on the file's candidate names first (no checker call for
 * other identifiers), then resolve the identifier's symbol through aliases and
 * look it up by identity among the symbols the declaring modules export as
 * constructors.
 */
function resolveConstructorRewrite(
  ctx: MacroContextImpl,
  ident: ts.Identifier
): (ConstructorMatch & { readonly symbol: ts.Symbol }) | undefined {
  const index = constructorIndexFor(ctx);
  if (index.names.size === 0) return undefined;
  if (!constructorCandidateNames(ctx, index).has(ident.text)) return undefined;
  const sym =
    resolveReferencedSymbol(ctx, ident, ts.SymbolFlags.Value) ?? resolveImportBinding(ctx, ident);
  const match = sym ? index.bySymbol.get(sym) : undefined;
  return match && sym ? { ...match, symbol: sym } : undefined;
}

/**
 * The declaration an identifier with NO value meaning refers to through an
 * import binding in scope, alias resolved. Before expansion an `@adt` null
 * variant (`Empty` in `@adt { Empty: null }`) exists only as an interface:
 * the `export const Empty = null` is what the macro generates. So a consumer's
 * `import { Empty }` (or `import type { Empty }`, or `Empty as Nothing`) has
 * no value symbol, and the checker resolves the reference `Empty` to nothing.
 * The import binding still names the variant's declaration: resolve it through
 * the checker (the binding in scope at the reference, then alias ->
 * declaration), so the caller compares by identity. Only consulted when the
 * value lookup found nothing, so a local value that shadows the import wins.
 */
function resolveImportBinding(ctx: MacroContextImpl, ident: ts.Identifier): ts.Symbol | undefined {
  // The scope lookup needs a real location; a synthetic identifier is looked
  // up from the file, as resolveReferencedSymbol does.
  const location = isProgramNode(ident) ? ident : ctx.sourceFile;
  const checker = ctx.typeChecker;
  try {
    const binding = checker.resolveName(ident.text, location, ts.SymbolFlags.Alias, false);
    return binding ? skipAlias(checker, binding) : undefined;
  } catch (error) {
    ctx.reportWarning(
      ident,
      `typesugar skipped @adt/@opaque erasure of '${ident.text}': its import could not be resolved (${error}).`
    );
    return undefined;
  }
}

/**
 * Is this identifier a value REFERENCE (something `None` -> `null` could
 * replace)? Declaration names, property names/keys, enum members, labels,
 * import/export specifiers, shorthand properties and type positions are not.
 */
export function isValueReferencePosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return true; // synthetic expression node
  if ((parent as { name?: ts.Node }).name === node) {
    // `x.None`, `{ None: 1 }`, `enum E { None }`, `function None() {}`, `const None`,
    // `class C { None() {} }`, `{ None }` (can't be replaced by a literal), ...
    return false;
  }
  if ((parent as { propertyName?: ts.Node }).propertyName === node) return false;
  if ((parent as { label?: ts.Node }).label === node) return false;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isImportEqualsDeclaration(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isTypeReferenceNode(parent) ||
    ts.isTypeQueryNode(parent) ||
    ts.isExpressionWithTypeArguments(parent) ||
    ts.isMetaProperty(parent)
  ) {
    return false;
  }
  return true;
}

/** The literal a constant erases to (`ConstructorRewrite.value`); undefined for anything else. */
function buildConstantExpression(
  factory: ts.NodeFactory,
  value: string | undefined
): ts.Expression | undefined {
  switch (value) {
    case undefined:
      return undefined;
    case "null":
      return factory.createNull();
    case "undefined":
      return factory.createIdentifier("undefined");
    case "true":
      return factory.createTrue();
    case "false":
      return factory.createFalse();
  }
  if (value.startsWith('"')) return factory.createStringLiteral(JSON.parse(value) as string);
  const magnitude = value.startsWith("-") ? value.slice(1) : value;
  if (magnitude === "" || !Number.isFinite(Number(magnitude))) return undefined;
  const number = factory.createNumericLiteral(magnitude);
  return value === magnitude
    ? number
    : factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, number);
}

/** Check if a path is absolute (Unix `/...` or Windows `C:/...` / `C:\...`). Browser-safe. */
function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[/\\]/.test(p);
}

/** For the expansion of a file: the specifier of each companion function that it calls. */
const companionModules = new WeakMap<
  RewriteScope,
  WeakMap<TypeRewriteEntry, Map<string, string | undefined>>
>();

/**
 * The module specifier the file being transformed imports `entry`'s companion
 * function `name` from, by module resolution. Undefined when it can't import
 * it. See {@link moduleSpecifierFor}.
 */
export function companionModuleSpecifier(
  ctx: RewriteScope,
  entry: TypeRewriteEntry,
  name: string
): string | undefined {
  // Per expansion: what decides it is recorded for each.
  const byEntry = getOrCreateWeak(companionModules, ctx, () => new WeakMap());
  const known = getOrCreateWeak(byEntry, entry, () => new Map());
  if (!known.has(name)) known.set(name, findCompanionModule(ctx, entry, name));
  return known.get(name);
}

function findCompanionModule(
  ctx: RewriteScope,
  entry: TypeRewriteEntry,
  name: string
): string | undefined {
  const declaringFile = entry.declarationFile
    ? ctx.program.getSourceFile(entry.declarationFile)
    : undefined;
  if (!declaringFile) {
    // Not a file of this program (a hand-written entry): only a package
    // specifier is usable, never an absolute path.
    return entry.sourceModule && !isAbsolutePath(normalizeSlashes(entry.sourceModule))
      ? entry.sourceModule
      : undefined;
  }
  return moduleSpecifierFor(ctx.program, ctx.sourceFile, declaringFile, name, entry.sourceModule);
}

/** Can `import { name }` bind it? `export { within as in }` gives a name that can't be. */
function canBeImported(name: string): boolean {
  if (name === "eval" || name === "arguments") return false;
  const kind = ts.identifierToKeywordKind(ts.factory.createIdentifier(name));
  return (
    kind === undefined ||
    (kind > ts.SyntaxKind.LastFutureReservedWord && kind !== ts.SyntaxKind.AwaitKeyword)
  );
}

/**
 * Can one call of the companion function take every value of `type`? A union
 * needs it to accept the union itself, or each member to be a value of one
 * instance: TypeScript finds no type argument of `toArray<A>(o: Option<A>)`
 * for an `Option<number> | Option<string>`.
 */
function isTakenWhole(
  ctx: RewriteScope,
  entry: TypeRewriteEntry,
  companion: string,
  type: ts.Type
): boolean {
  const checker = ctx.typeChecker;
  let taken = false;
  forEachTypeWithin(checker, type, (t) => {
    const isInstance = getTypeRewriteForType(ctx.program, t) !== undefined;
    taken ||= isInstance && checker.isTypeAssignableTo(type, t);
    return taken || isInstance;
  });
  if (taken) return true;
  const file = ctx.program.getSourceFile(entry.declarationFile);
  const symbol = file && getModuleExportSymbols(checker, file).get(companion);
  if (!symbol) return false;
  return checker
    .getTypeOfSymbolAtLocation(symbol, file)
    .getCallSignatures()
    .some(({ parameters: [self] }) => {
      return (
        self && checker.isTypeAssignableTo(type, checker.getTypeOfSymbolAtLocation(self, file))
      );
    });
}

/** What `call` is called on; undefined when it can't be told. */
function writtenReceiverType(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  call: MethodCall
): ts.Type | undefined {
  const type = receiverTypeAt(ctx, call);
  if (ctx.isTypeReliable(type)) return type;
  // `xs.firstOption().map(f)`: made by an extension, which TypeScript has no type for.
  return sugaredReceiverTypeOf(ctx, resolveExtensionFromImports, call).type;
}

/** The function that a method of an `@opaque` type is a call of. */
interface Companion {
  readonly entry: TypeRewriteEntry;
  readonly name: string;
  /** Is the value of the erased type itself, not a branded or constrained one or a union? */
  readonly isOfType: boolean;
}

/** The `@opaque` types that a value of `receiverType` is of, each with a function for the method. */
const entriesWithMethod = (
  scope: RewriteScope,
  receiverType: ts.Type,
  methodName: string
): readonly TypeRewriteEntry[] =>
  getMemberRewrites(
    scope.program,
    receiverType,
    methodName,
    (e) => e.methods?.has(methodName) === true && !(e.transparent && isInDefiningModule(scope, e))
  );

/**
 * The companion function that `.methodName()` on a value of `receiverType` is a call of, for an
 * `@opaque` type. Matched by the declarations the type resolves to, not by name: an unrelated
 * `class Option` is never rewritten.
 */
export function companionFor(
  scope: RewriteScope,
  receiverType: ts.Type,
  methodName: string,
  /** Is that the type of the value itself, so that it has the brand that the type has? */
  isOfValue = true
): Companion | undefined {
  const entries = entriesWithMethod(scope, receiverType, methodName);
  // Two companion functions: neither is right for the other type's method.
  if (entries.length !== 1) return undefined;
  const [entry] = entries;
  const name = entry.methods!.get(methodName)!;
  if (!canBeImported(name)) return undefined;
  const isOfType = getTypeRewriteForType(scope.program, receiverType) !== undefined;
  if (!isOfType && !(isOfValue && isTakenWhole(scope, entry, name, receiverType))) return undefined;
  return { entry, name, isOfType };
}

/** The type of the companion function `name` that `entry` has for a method. */
export function companionType(
  program: ts.Program,
  entry: TypeRewriteEntry,
  name: string
): ts.Type | undefined {
  const checker = program.getTypeChecker();
  const declaredIn = program.getSourceFile(entry.declarationFile);
  const symbol = declaredIn && getModuleExportSymbols(checker, declaredIn).get(name);
  return symbol && checker.getTypeOfSymbolAtLocation(symbol, declaredIn);
}

/**
 * Rewrite a method call on an @opaque type.
 *
 * When a `methodInlines` pattern is registered for the method, the call is
 * inlined to a null-check expression (e.g., `x.map(fn)` → `x != null ? fn(x) : null`).
 * When the receiver is a literal `null`, the expression is constant-folded.
 * Falls back to standalone function call rewriting when no inline pattern exists.
 */
export function tryRewriteOpaqueMethodCall(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression,
  /**
   * Given the report for a call that no function can be called for: this file can't import it, or
   * none takes every value. Left in the code it throws, so make the report once every other
   * rewrite of a method call has declined it.
   */
  onLeft?: (report: () => void) => void
): ts.Expression | undefined {
  if (!ts.isPropertyAccessExpression(node.expression)) return undefined;

  const guarded = checkMethodCallDispatchGuards(ctx, resolveMacroFromSymbol, node);
  if (!guarded) return undefined;
  const { propAccess, methodName, receiver } = guarded;

  // Cheap pre-filter: no checker call unless some entry has this method.
  if (!programTypeRewrites(ctx).some((e) => e.methods?.has(methodName))) return undefined;
  // The checker can't type a macro-synthesized receiver (CLAUDE.md).
  if (!isProgramNode(receiver)) return undefined;

  let receiverType: ts.Type | undefined;
  try {
    receiverType = writtenReceiverType(ctx, resolveExtensionFromImports, node as MethodCall);
  } catch (error) {
    ctx.reportWarning(
      node,
      `typesugar skipped @opaque method erasure of '.${methodName}()': the receiver type could not be resolved (${error}).`
    );
    return undefined;
  }
  if (!receiverType) return undefined;

  // By the type of another variable than the receiver's, maybe.
  const isHidden = generatedScopesOf(ctx).hidesVariable(ctx.typeChecker);
  const companion = companionFor(ctx, receiverType, methodName, !isHidden);
  if (!companion) {
    const type = receiverType;
    if (!isHidden) onLeft?.(() => reportWithoutCompanion(ctx, propAccess, type));
    return undefined;
  }
  const { entry, name: standaloneFnName } = companion;
  const typeName = entry.typeName;
  const isUnsure = isHidden || !companion.isOfType;

  const keepChain = (): void =>
    chainsOf(ctx).keep(node, typeOfExpression(ctx, resolveExtensionFromImports));
  const inlinePattern = entry.methodInlines?.get(methodName);
  if (inlinePattern) {
    keepChain();
    const visitedReceiver = ts.visitNode(receiver, visit) as ts.Expression;
    const visitedArgs = node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression);
    const result = buildOpaqueInlineExpression(
      ctx.factory,
      (prefix) => ctx.generateUniqueName(prefix),
      inlinePattern,
      // An erased receiver (`Some(x).map(f)`) is decided on as the value it
      // erased to, so a literal still folds and an identifier is still read twice.
      skipErasures(visitedReceiver),
      visitedArgs,
      verbose,
      typeName,
      methodName
    );
    if (result) {
      const callee = node.expression;
      const written = (): ts.Expression =>
        ctx.factory.updateCallExpression(
          node,
          ctx.factory.updatePropertyAccessExpression(callee, visitedReceiver, callee.name),
          visitTypeArguments(node, visit),
          visitedArgs
        );
      return preserveSourceMap(
        eraseTo(ctx.factory, result, written, { isRead: true, isUnsure }),
        node
      );
    }
  }

  // Schedule an import if the standalone function comes from another module --
  // uses the shared reference-hygiene mechanism (ctx.ensureImport) and the
  // identifier IT RETURNS (which may be a conflict-safe alias), matching the
  // pattern already used by method-sugar.ts / tryRewriteTypeclassOperator.
  const companionModule = companionModuleSpecifier(ctx, entry, standaloneFnName);
  const declaredIn = ctx.program.getSourceFile(entry.declarationFile);
  if (!companionModule && declaredIn) {
    onLeft?.(() => reportUnreachable(ctx, propAccess, companion, declaredIn));
    return undefined;
  }
  const resolvedFnName = companionModule
    ? ctx.ensureImport(standaloneFnName, companionModule).text
    : standaloneFnName;

  if (verbose) {
    console.log(`[typesugar] Type rewrite: ${typeName}.${methodName}() → ${resolvedFnName}(...)`);
  }

  reportUnfilledImplicit(ctx, node, standaloneFnName, () =>
    companionType(ctx.program, entry, standaloneFnName)?.getCallSignatures()
  );

  const ext: StandaloneExtensionInfo = {
    methodName: resolvedFnName,
    forType: entry.typeName,
  };

  const rewritten = buildStandaloneExtensionCall(
    ctx.factory,
    ext,
    receiver,
    Array.from(node.arguments)
  );

  try {
    keepChain();
    const visited = ts.visitNode(rewritten, visit) as ts.Expression;
    return preserveSourceMap(visited, node);
  } catch (error) {
    ctx.reportError(node, `Type rewrite method erasure failed: ${error}`);
    return undefined;
  }
}

/** Report a method that is left in the code, where it throws (TS9228). */
function reportLeftMethod(
  ctx: MacroContextImpl,
  { name: member }: ts.PropertyAccessExpression,
  typeName: string,
  explain: () => { why: string; help: string[] }
): void {
  if (acceptsError(ctx.sourceFile, member.getStart(ctx.sourceFile))) return;
  const { why, help } = explain();
  ctx
    .diagnostic(TS9228)
    .at(member)
    .withArgs({ member: member.text, kind: "@opaque", type: typeName })
    .note(why)
    .help(...help)
    .emit();
}

/** Report a method of `type` that {@link companionFor} has no function for, if it is a method of `@opaque` types. */
function reportWithoutCompanion(
  ctx: MacroContextImpl,
  access: ts.PropertyAccessExpression,
  type: ts.Type
): void {
  const method = access.name.text;
  const entries = entriesWithMethod(ctx, type, method);
  if (entries.length === 0) return;
  const written = ctx.typeChecker.typeToString(type);
  const [{ typeName, methods }] = entries;
  const name = methods!.get(method)!;
  reportLeftMethod(ctx, access, typeName, () => {
    if (entries.length > 1) {
      const types = entries.map((e) => `'${e.typeName}'`).join(" and ");
      return {
        why: `${types} each have a function of their own for '.${method}()', and a value of type '${written}' can be of either`,
        help: [`If you know which type it is, say so: '(value as ${typeName}).${method}()'`],
      };
    }
    if (!canBeImported(name)) {
      return {
        why: `the function that '.${method}()' becomes is exported as '${name}', and a reserved word can't be imported`,
        help: [`Export it under another name, or ask the author of '${typeName}' to`],
      };
    }
    return {
      why: `no single call of '${name}', the function that '.${method}()' becomes, takes every value of type '${written}'`,
      help: [
        `Give the value one '${typeName}' type that includes the others: 'Option<number | string>' for 'Option<number> | Option<string>'`,
      ],
    };
  });
}

/** Report a method whose function, declared in `target`, this file can't import. */
function reportUnreachable(
  ctx: MacroContextImpl,
  access: ts.PropertyAccessExpression,
  { entry: { typeName }, name }: Companion,
  target: ts.SourceFile
): void {
  recordProjectRead(); // An import in another file can lead to the function later.
  reportLeftMethod(ctx, access, typeName, () => {
    const unreachable = whyUnreachable(ctx.program, ctx.sourceFile, target);
    const { why, help } = explained(unreachable, name, typeName, target.fileName);
    const becomes = `the function that '.${access.name.text}()' becomes`;
    return { why: `typesugar can't import '${name}', ${becomes}: ${why}`, help };
  });
}

/** Why a file can't import the function `name` of the type `typeName`, and what to do about it. */
function explained(
  unreachable: Unreachable,
  name: string,
  typeName: string,
  declaredIn: string
): { why: string; help: string[] } {
  switch (unreachable.because) {
    case "node10":
      return {
        why: `"moduleResolution": "node10" doesn't read the "exports" of '${unreachable.library}'`,
        help: [
          `In tsconfig.json, set "module" and "moduleResolution" to "nodenext" or "node16" (both fit a CommonJS project)`,
          `Or set "moduleResolution" to "bundler", which works with "module": "commonjs" from TypeScript 6 on`,
        ],
      };
    case "not-installed":
      return {
        why: `it is in '${unreachable.library}', which isn't installed for this file`,
        help: [`Add '${unreachable.library}' to the dependencies in package.json, and install it`],
      };
    case "other-copy": {
      const { library, root, installed } = unreachable;
      return {
        why: `'${typeName}' comes from the copy of '${library}' in '${root}', and this file would import the one in '${installed}'`,
        help: [`Install one copy of '${library}' for this project and the packages it uses`],
      };
    }
    case "not-for-format": {
      const { library, isCommonJS } = unreachable;
      const [has, wants] = isCommonJS ? ["a CommonJS", "an ES"] : ["an ES", "a CommonJS"];
      return {
        why: `the "exports" of '${library}' have nothing for ${has} module, which this file is`,
        help: [
          `Make this file ${wants} module, by its extension or the "type" in package.json`,
          `Or ask the author of '${library}' for an entry that ${has} module can import`,
        ],
      };
    }
    case "no-entry": {
      const { library } = unreachable;
      return {
        why: `none of the entries of '${library}' that typesugar tried leads to it`,
        help: [
          `If a module exports it, import that one in this file`,
          `Or compare the "exports" of '${library}' with "moduleResolution" and "customConditions" in tsconfig.json: an entry may need other options`,
        ],
      };
    }
    case "not-exported": {
      const { library, unread } = unreachable;
      return {
        why: `no entry of '${library}' that this project loads exports it`,
        help: [
          unread === undefined
            ? `If another module exports it, import that one in this file`
            : `Import '${unread}' in this file, if it exports '${name}': this project doesn't load it yet`,
          `Or export '${name}' next to '${typeName}' from an entry of '${library}', or ask its author to`,
        ],
      };
    }
    case "no-package":
      return {
        why: `no relative import of this project leads to '${declaredIn}', which declares it`,
        help: [`Import '${typeName}' from that file by a relative path`],
      };
  }
}

function isNullLiteral(node: ts.Expression): boolean {
  return node.kind === ts.SyntaxKind.NullKeyword;
}

function isSimpleExpression(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) ||
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    isNullLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.UndefinedKeyword
  );
}

/**
 * Can this argument be moved into a conditional branch without changing
 * behavior? Evaluating it has no side effects and its value can't change in
 * between: literals, plain identifiers and function expressions (creating a
 * closure is unobservable). Anything else must be evaluated once, eagerly,
 * as in the original method call.
 */
function isTriviallyEvaluable(node: ts.Expression): boolean {
  node = skipErasures(node);
  return (
    isSimpleExpression(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node)
  );
}

/**
 * Build an inlined expression for an @opaque method call.
 * When the receiver is a literal `null`, constant-folds the result.
 *
 * The receiver must be evaluated once, before the arguments, and every
 * argument exactly once (eagerly), as in the original `recv.method(args)`.
 * So when the receiver is complex or any argument is not trivially
 * evaluable, the ternary is wrapped in an IIFE whose parameters -- fresh
 * hygienic names from `uniqueName`, never a fixed `_opt` that a user
 * reference inside an argument could resolve to -- bind the receiver and
 * those arguments, in source order:
 *
 *   `getOpt().map(mk())` -> `((o, a) => o != null ? a(o) : null)(getOpt(), mk())`
 */
function buildOpaqueInlineExpression(
  factory: ts.NodeFactory,
  uniqueName: (prefix: string) => ts.Identifier,
  pattern: MethodInlinePattern,
  receiver: ts.Expression,
  args: ts.Expression[],
  verbose: boolean,
  typeName: string,
  methodName: string
): ts.Expression | undefined {
  const argsTrivial = args.every(isTriviallyEvaluable);

  if (argsTrivial && isNullLiteral(receiver)) {
    if (verbose) {
      console.log(`[typesugar] Opaque inline (constant-folded null): ${typeName}.${methodName}()`);
    }
    return constantFoldNull(factory, pattern, args);
  }

  if (argsTrivial && isKnownNonNullLiteral(receiver)) {
    if (verbose) {
      console.log(
        `[typesugar] Opaque inline (constant-folded non-null): ${typeName}.${methodName}()`
      );
    }
    return constantFoldNonNull(factory, pattern, receiver, args);
  }

  if (verbose) {
    console.log(`[typesugar] Opaque inline (inlined): ${typeName}.${methodName}()`);
  }

  if (argsTrivial && isSimpleExpression(receiver)) {
    return buildInlineTernary(factory, pattern, receiver, args);
  }

  // Bind the receiver (unless it's a literal) and every non-trivial argument.
  const params: ts.ParameterDeclaration[] = [];
  const callArgs: ts.Expression[] = [];
  const bind = (expr: ts.Expression, prefix: string): ts.Expression => {
    const name = uniqueName(prefix);
    params.push(
      factory.createParameterDeclaration(
        undefined,
        undefined,
        name,
        undefined,
        undefined,
        undefined
      )
    );
    callArgs.push(expr);
    return factory.createIdentifier(name.text);
  };

  const receiverRef =
    isNullLiteral(receiver) || isKnownNonNullLiteral(receiver) ? receiver : bind(receiver, "opt");
  const argRefs = args.map((a, i) => (isTriviallyEvaluable(a) ? a : bind(a, `optArg${i}`)));

  const body = buildInlineTernary(factory, pattern, receiverRef, argRefs);
  if (!body) return undefined;

  const arrow = factory.createArrowFunction(
    undefined,
    undefined,
    params,
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    body
  );
  return factory.createCallExpression(
    factory.createParenthesizedExpression(arrow),
    undefined,
    callArgs
  );
}

function isKnownNonNullLiteral(node: ts.Expression): boolean {
  return (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  );
}

/**
 * When the receiver is a known non-null literal (string, number, boolean),
 * the null check can be eliminated entirely.
 */
function constantFoldNonNull(
  factory: ts.NodeFactory,
  pattern: MethodInlinePattern,
  receiver: ts.Expression,
  args: ts.Expression[]
): ts.Expression | undefined {
  switch (pattern.kind) {
    case "null-check-apply": {
      const fn = args[0];
      return fn ? factory.createCallExpression(fn, undefined, [receiver]) : undefined;
    }
    case "null-check-predicate": {
      const pred = args[0];
      if (!pred) return undefined;
      return factory.createConditionalExpression(
        factory.createCallExpression(pred, undefined, [receiver]),
        undefined,
        receiver,
        undefined,
        factory.createNull()
      );
    }
    case "null-coalesce-call":
    case "null-coalesce-value":
      return receiver;
    case "fold": {
      const onSome = args[1];
      return onSome ? factory.createCallExpression(onSome, undefined, [receiver]) : undefined;
    }
  }
}

function constantFoldNull(
  factory: ts.NodeFactory,
  pattern: MethodInlinePattern,
  args: ts.Expression[]
): ts.Expression | undefined {
  switch (pattern.kind) {
    case "null-check-apply":
    case "null-check-predicate":
      return factory.createNull();
    case "null-coalesce-call": {
      const defaultFn = args[0];
      return defaultFn ? factory.createCallExpression(defaultFn, undefined, []) : undefined;
    }
    case "null-coalesce-value":
      return args[0];
    case "fold": {
      const onNone = args[0];
      return onNone ? factory.createCallExpression(onNone, undefined, []) : undefined;
    }
  }
}

function buildInlineTernary(
  factory: ts.NodeFactory,
  pattern: MethodInlinePattern,
  receiver: ts.Expression,
  args: ts.Expression[]
): ts.Expression | undefined {
  const nullExpr = factory.createNull();
  const notNull = factory.createBinaryExpression(
    receiver,
    ts.SyntaxKind.ExclamationEqualsToken,
    nullExpr
  );

  switch (pattern.kind) {
    case "null-check-apply": {
      const fn = args[0];
      if (!fn) return undefined;
      return factory.createConditionalExpression(
        notNull,
        undefined,
        factory.createCallExpression(fn, undefined, [receiver]),
        undefined,
        nullExpr
      );
    }

    case "null-check-predicate": {
      const pred = args[0];
      if (!pred) return undefined;
      return factory.createConditionalExpression(
        factory.createBinaryExpression(
          notNull,
          ts.SyntaxKind.AmpersandAmpersandToken,
          factory.createCallExpression(pred, undefined, [receiver])
        ),
        undefined,
        receiver,
        undefined,
        nullExpr
      );
    }

    case "null-coalesce-call": {
      const defaultFn = args[0];
      if (!defaultFn) return undefined;
      return factory.createConditionalExpression(
        notNull,
        undefined,
        receiver,
        undefined,
        factory.createCallExpression(defaultFn, undefined, [])
      );
    }

    case "null-coalesce-value": {
      const defaultVal = args[0];
      if (!defaultVal) return undefined;
      return factory.createConditionalExpression(
        notNull,
        undefined,
        receiver,
        undefined,
        defaultVal
      );
    }

    case "fold": {
      const onNone = args[0];
      const onSome = args[1];
      if (!onNone || !onSome) return undefined;
      return factory.createConditionalExpression(
        notNull,
        undefined,
        factory.createCallExpression(onSome, undefined, [receiver]),
        undefined,
        factory.createCallExpression(onNone, undefined, [])
      );
    }
  }
}

/**
 * `Some` and `None` for the `@opaque` type `type`, for code generated outside
 * the source that uses them: how to write each in the checked text, around a
 * value that has the representation already. A constructor the type doesn't
 * have is undefined.
 */
export function keptConstructorsOf(
  ctx: MacroContextImpl,
  type: ts.Type
):
  | {
      /** `Some(value)`, for a value that is what `Some` erases to. */
      identity?: (value: ts.Expression) => ts.Expression;
      /** `None` for `null`, by what it erases to. */
      constant: (value: ts.Expression) => ts.Expression;
    }
  | undefined {
  const entry = resolveTypeRewriteEntry(ctx, type)?.entry;
  if (!entry?.constructors || (entry.transparent && isInDefiningModule(ctx, entry))) {
    return undefined;
  }
  const f = ctx.factory;
  /** `value`, checked as `written` with the constructor `name`; as it is where that can't be imported. */
  const eraseFrom = (
    value: ts.Expression,
    name: string,
    written: (constructor: ts.Identifier, value: ts.Expression) => ts.Expression
  ): ts.Expression => {
    const module = companionModuleSpecifier(ctx, entry, name);
    if (!module) return value;
    const as = checkedAlias(ctx.sourceFile, name, module);
    const kept = (v: ts.Expression): ts.Expression => written(f.createIdentifier(as), v);
    return eraseTo(f, value, kept, { imports: [{ name, as, module }] });
  };
  const all = [...entry.constructors];
  const identity = all.find(([, c]) => c.kind === "identity")?.[0];
  return {
    identity:
      identity === undefined
        ? undefined
        : (value) =>
            eraseFrom(value, identity, (some, v) => f.createCallExpression(some, undefined, [v])),
    constant: (value) => {
      const found = all.find(
        ([, c]) =>
          c.kind === "constant" && isSameConstant(buildConstantExpression(f, c.value), value)
      );
      return found ? eraseFrom(value, found[0], (none) => none) : value;
    },
  };
}

/** Per file: the name each export is imported under in the checked text only. */
const checkedAliases = new WeakMap<ts.SourceFile, Map<string, string>>();

/** `__Some_checked`, or the next one that is neither in the file nor another module's `Some`. */
function checkedAlias(file: ts.SourceFile, name: string, module: string): string {
  let aliases = checkedAliases.get(file);
  if (!aliases) checkedAliases.set(file, (aliases = new Map()));
  const key = JSON.stringify([module, name]);
  let alias = aliases.get(key);
  if (alias === undefined) {
    const taken = new Set(aliases.values());
    alias = `__${name}_checked`;
    for (let i = 2; taken.has(alias) || file.text.includes(alias); i++) {
      alias = `__${name}_checked${i}`;
    }
    aliases.set(key, alias);
  }
  return alias;
}

function isSameConstant(a: ts.Expression | undefined, b: ts.Expression): boolean {
  if (!a) return false;
  const text = (e: ts.Expression): string | undefined =>
    ts.isIdentifier(e) || ts.isLiteralExpression(e) ? e.text : undefined;
  return a.kind === b.kind && text(a) === text(b);
}

/**
 * Erase an @opaque constructor call: `Some(x)` → `x`, `Left(e)` → literal.
 */
export function tryEraseOpaqueConstructorCall(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  node: ts.CallExpression
): ts.Expression | undefined {
  if (!ts.isIdentifier(node.expression)) return undefined;

  const ctorName = node.expression.text;

  // Resolved by the callee's symbol, not its name: only a call to the
  // registered entry's own constructor is erased (see resolveConstructorRewrite).
  const resolved = resolveConstructorRewrite(ctx, node.expression);
  if (resolved) {
    const { entry, ctor } = resolved;

    if (entry.transparent && isInDefiningModule(ctx, entry)) {
      return undefined;
    }

    if (ctor.kind === "identity") {
      // `Box(...pair)`: which argument is the value isn't known here. The
      // constructor is a function that returns it, so the call stays.
      // `Opt()` for an optional parameter has none; TypeScript reports a wrong
      // number of them.
      const [argument] = node.arguments;
      if (!argument || node.arguments.length > 1 || ts.isSpreadElement(argument)) return undefined;

      if (verbose) {
        console.log(`[typesugar] Constructor erasure: ${ctorName}(arg) → arg`);
      }

      const visited = ts.visitNode(argument, visit) as ts.Expression;
      const typeArguments = visitTypeArguments(node, visit);
      const written = (value: ts.Expression): ts.Expression =>
        ctx.factory.updateCallExpression(node, node.expression, typeArguments, [value]);
      return preserveSourceMap(eraseTo(ctx.factory, visited, written), node);
    }

    if (ctor.kind === "constant") {
      // The arguments may do something: the call stays, to fail as written.
      const value =
        node.arguments.length === 0 ? buildConstantExpression(ctx.factory, ctor.value) : undefined;
      if (!value) return undefined;
      if (verbose) {
        console.log(`[typesugar] Constructor erasure: ${ctorName}(...) → ${ctor.value}`);
      }
      return preserveSourceMap(eraseTo(ctx.factory, value, keptCall(ctx, visit, node)), node);
    }

    // A "custom" rewrite whose expression is the constructor's own name (what
    // `@adt` registers for object-building variants) would turn `Circle(5)`
    // into the bare function `Circle`, dropping the arguments -- the call
    // already IS the runtime representation, so leave it as-is.
    if (ctor.kind === "custom" && ctor.value && ctor.value !== ctorName) {
      if (verbose) {
        console.log(`[typesugar] Constructor erasure: ${ctorName}(...) → ${ctor.value}`);
      }
      const value = ctx.factory.createIdentifier(ctor.value);
      return preserveSourceMap(eraseTo(ctx.factory, value, keptCall(ctx, visit, node)), node);
    }
  }

  return undefined;
}

/** The type arguments of `node`, which can hold a type macro. */
function visitTypeArguments(
  node: ts.CallExpression,
  visit: VisitFn
): ts.NodeArray<ts.TypeNode> | undefined {
  return node.typeArguments && ts.visitNodes(node.typeArguments, visit, ts.isTypeNode);
}

/** `node`, whose arguments the JavaScript doesn't have, with them expanded for the checked text. */
function keptCall(
  ctx: MacroContextImpl,
  visit: VisitFn,
  node: ts.CallExpression
): () => ts.Expression {
  const args = node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression);
  const typeArguments = visitTypeArguments(node, visit);
  return () => ctx.factory.updateCallExpression(node, node.expression, typeArguments, args);
}

/**
 * Erase a bare constant constructor reference: `None` → `null`.
 */
export function tryEraseOpaqueConstantRef(
  ctx: MacroContextImpl,
  verbose: boolean,
  node: ts.Identifier
): ts.Expression | undefined {
  const name = node.text;

  if (!isValueReferencePosition(node)) return undefined;

  const resolved = resolveConstructorRewrite(ctx, node);
  if (!resolved || resolved.ctor.kind !== "constant") return undefined;
  const { entry, ctor } = resolved;

  if (entry.transparent && isInDefiningModule(ctx, entry)) {
    return undefined;
  }

  const erased = buildConstantExpression(ctx.factory, ctor.value);
  if (!erased) return undefined;

  if (verbose) {
    console.log(`[typesugar] Constant constructor ref erasure: ${name} → ${ctor.value}`);
  }

  return preserveSourceMap(
    eraseTo(ctx.factory, erased, () => node),
    node
  );
}
