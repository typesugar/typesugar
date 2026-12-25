/**
 * Auto-specialization and return-type-driven specialization.
 *
 * Extracts instance dictionaries from @impl-annotated declarations,
 * inlines method bodies for zero-cost typeclass dispatch, and
 * rewrites function calls based on contextual return types.
 */

import * as ts from "typescript";
import { tagMacroOutput } from "./origin-tags.js";
import { keptConstructorsOf } from "./rewriting.js";

import {
  getInstanceMethodsForDeclaration,
  mayHaveInstanceMethods,
  getPrimitiveIntrinsicMethods,
  SpecializationCache,
  createHoistedSpecialization,
  classifyInlineFailureDetailed,
  getInlineFailureHelp,
  inlineMethod,
  inlineMethodAsStatements,
  getResultAlgebras,
  getResultSources,
  resultAlgebraKey,
  analyzeForFlattening,
  flattenReturnsToExpression,
  getInstanceName,
  rewrittenSyntax,
  tryExtractInstanceFromSource as sharedTryExtractInstanceFromSource,
  mayBeInstance,
  collectMethodFreeNames,
  collectMethodLocalBindings,
  forEachMethodFreeReference,
  getOpMapForTypeclass,
  isImplicitDefault,
  implicitFillInTarget,
  dictionaryOperatorDispatch,
  activatedOperatorTypeclasses,
  type DictMethod,
  type DictMethodMap,
  type InlineOptions,
  type ResultAlgebra,
  type ResultSource,
  type DeclarationRef,
} from "@typesugar/macros";

import {
  MacroContextImpl,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  preserveSourceMap,
  cloneWithoutComments,
  cloneNodeDeep,
  extractTypeArgumentsContent,
  typeToPortableTypeNode,
  followTypeclassSymbol,
  resolveModuleInProgram,
  TS9602,
  type MacroDefinition,
  declarationsWithCode,
  declaringFiles,
  isDeclaredOnlyInDefaultLib,
} from "@typesugar/core";
import { isTypeOnlyBinding, resolveMacroFromSymbol } from "./import-resolution.js";

// ---------------------------------------------------------------------------
// Void return type detection
// ---------------------------------------------------------------------------

/**
 * Check if a function has a void return type.
 * Used to suppress "no return statement" warnings for void functions,
 * since that's expected behavior.
 */
function isVoidReturnType(
  typeChecker: ts.TypeChecker,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration
): boolean {
  // Check explicit return type annotation
  if (fn.type) {
    if (fn.type.kind === ts.SyntaxKind.VoidKeyword) {
      return true;
    }
  }

  // Infer from type checker
  try {
    const signature = typeChecker.getSignatureFromDeclaration(fn);
    if (signature) {
      const returnType = typeChecker.getReturnTypeOfSignature(signature);
      return !!(returnType.flags & ts.TypeFlags.Void);
    }
  } catch {
    // Not a degrading fallback: this only decides whether the TS9602 for a
    // body with no return statement is shown (the call is not specialized
    // either way), and a failure shows it.
  }

  return false;
}

// ---------------------------------------------------------------------------
// Source-based instance extraction
//
// PEP-053 Wave 2: instance-name extraction is shared with the legacy
// transformer and lives in @typesugar/macros (instance-extraction.ts). It
// resolves import aliases, identifier-alias consts, zero-arg factories,
// indirect members, and companion paths, and accepts `@impl`-tagged OR
// typeclass-annotated declarations (the unified criteria).
// ---------------------------------------------------------------------------

export function tryExtractInstanceFromSource(
  ctx: MacroContextImpl,
  argExpr: ts.Expression
): DictMethodMap | undefined {
  return sharedTryExtractInstanceFromSource(ctx, argExpr);
}

// ---------------------------------------------------------------------------
// Call-site scope checks (deep review 1.0: tc#8, tc#18, core#4, core#9)
//
// Shape note (CLAUDE.md "Resolving things a macro just generated"): instance
// dictionaries are resolved through the CHECKER — a symbol lookup at the call
// site, then source extraction from that declaration — not through the
// name-keyed registry, which conflates same-named declarations across files.
// The registry is consulted only for references the checker cannot resolve
// at all (nothing exists there that could be shadowed or confused).
// ---------------------------------------------------------------------------

const VALUE_MEANING = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;

/**
 * One-line visible trace for a checker failure we degrade on (CLAUDE.md:
 * a caught checker exception must not vanish silently).
 */
const reportedCheckerFailures = new WeakMap<ts.SourceFile, Set<string>>();

function warnCheckerFailure(
  ctx: MacroContextImpl,
  node: ts.Node | undefined,
  what: string,
  error: unknown
): void {
  const at = node && !isSyntheticNode(node) ? node : ctx.sourceFile;
  // Once per (place, what): the same failure recurs for every call that asks.
  let seen = reportedCheckerFailures.get(ctx.sourceFile);
  if (!seen) reportedCheckerFailures.set(ctx.sourceFile, (seen = new Set()));
  const key = `${at === ctx.sourceFile ? -1 : at.pos}\0${what}`;
  if (seen.has(key)) return;
  seen.add(key);
  ctx.reportWarning(at, `typesugar skipped ${what}: the type checker failed (${error}).`);
}

/** `"error"` means the checker threw; a warning has already been reported. */
function resolveNameAt(
  ctx: MacroContextImpl,
  name: string,
  location: ts.Node
): ts.Symbol | undefined | "error" {
  try {
    return ctx.typeChecker.resolveName(name, location, VALUE_MEANING, false);
  } catch (error) {
    warnCheckerFailure(ctx, location, `resolving '${name}' at the call site`, error);
    return "error";
  }
}

/**
 * {@link resolveNameAt} for a name an inlined body uses as a VALUE: a binding
 * that exists there only as a type (see {@link isTypeOnlyBinding}) counts as
 * no binding — the body would throw a ReferenceError there.
 */
function resolveValueAt(
  ctx: MacroContextImpl,
  name: string,
  location: ts.Node
): ts.Symbol | undefined | "error" {
  const symbol = resolveNameAt(ctx, name, location);
  if (!symbol || symbol === "error") return symbol;
  try {
    return isTypeOnlyBinding(ctx.typeChecker, symbol) ? undefined : symbol;
  } catch (error) {
    warnCheckerFailure(ctx, location, `resolving '${name}' at the call site`, error);
    return "error";
  }
}

/**
 * Do `a` and `b` denote the same declaration, after import aliases? When the
 * checker fails on an alias they are taken as different (the method is then
 * called through its instance, always correct), and `onFailure` is told so
 * the caller can warn.
 */
function sameSymbol(
  checker: ts.TypeChecker,
  a: ts.Symbol,
  b: ts.Symbol,
  onFailure: (error: unknown) => void
): boolean {
  if (a === b) return true;
  const resolve = (s: ts.Symbol): ts.Symbol | undefined => {
    if (!(s.flags & ts.SymbolFlags.Alias)) return s;
    try {
      return checker.getAliasedSymbol(s);
    } catch (error) {
      onFailure(error);
      return undefined;
    }
  };
  const ra = resolve(a);
  const rb = ra && resolve(b);
  return ra !== undefined && ra === rb;
}

function isModuleScopeDecl(decl: ts.Node): boolean {
  let node: ts.Node | undefined = decl.parent;
  while (node && !ts.isSourceFile(node)) {
    if (ts.isFunctionLike(node) || ts.isBlock(node)) return false;
    node = node.parent;
  }
  return true;
}

/** A real (program-attached) node to resolve names at, if any. */
function realLocation(...candidates: (ts.Node | undefined)[]): ts.Node | undefined {
  for (const c of candidates) {
    if (!c) continue;
    if (!isSyntheticNode(c) && c.parent) return c;
    const original = ts.getOriginalNode(c);
    if (original && original !== c && !isSyntheticNode(original) && original.parent) {
      return original;
    }
  }
  return undefined;
}

/** Why a method body can't be inlined at a call site (see {@link methodFreeNameMismatch}). */
interface FreeNameMismatch {
  /** The free name that doesn't resolve the same there (absent: no body). */
  name?: string;
  /** It resolves to nothing there: the body would throw a ReferenceError. */
  notInScope?: boolean;
}

/**
 * Would every free identifier of `method`'s body mean the same thing at
 * `location` as where the method was defined? (A call-site local named like a
 * module-level helper or like `String` would otherwise capture it — tc#18 —
 * and a module-private helper of the instance's own file would be copied
 * where it isn't bound at all: `ordNumber.eqv` in another file became
 * `compareNumber(x, y) === EQ`, a ReferenceError — turf case study, round 2.)
 * Returns the first name that doesn't, or undefined when all do.
 *
 * Comparison by identity: the symbol the name resolves to at `location`
 * against the one recorded where the method is defined (`freeSymbols`).
 *
 * With no real location (a synthetic call produced by another rewrite with no
 * original node) this cannot be checked and returns undefined — the
 * pre-existing behaviour; see the report's "Needs from other owners".
 */
function methodFreeNameMismatch(
  ctx: MacroContextImpl,
  method: DictMethod,
  location: ts.Node | undefined
): FreeNameMismatch | undefined {
  if (!method.node) return {};
  if (!location) return undefined;
  let locals: Set<string> | undefined;
  const ownName = ownNameOf(method);
  for (const name of collectMethodFreeNames(method.node)) {
    const actual = resolveValueAt(ctx, name, location);
    if (actual === "error") return { name };
    // A function's own name (`function sh(t) { … sh(t.l) … }`) is bound by the
    // function, which inlining drops.
    if (name === ownName) {
      if (method.declaration && actual?.declarations?.some((d) => d === method.declaration)) {
        continue;
      }
      return { name };
    }
    const expected = method.freeSymbols?.get(name);
    if (expected) {
      if (!actual) return { name, notInScope: true };
      if (
        !sameSymbol(ctx.typeChecker, actual, expected, (e) =>
          warnCheckerFailure(ctx, location, `comparing '${name}' with its declaration`, e)
        )
      ) {
        return { name };
      }
      continue;
    }
    // No recorded symbol: a body-local name, or a method registered without
    // checker info (primitive intrinsics, a synthetic member). Accept only a
    // name the body binds itself, a lib/ambient binding, or the call-site
    // file's own module scope.
    if (!actual) {
      // With recorded symbols, an unrecorded name was judged by the checker
      // where the method is defined: bound inside the body (or `undefined`).
      if (method.freeSymbols) continue;
      locals ??= collectMethodLocalBindings(method.node);
      if (locals?.has(name)) continue;
      return { name, notInScope: true };
    }
    const decls = actual.declarations ?? [];
    if (decls.length === 0) continue;
    if (decls.every((d) => d.getSourceFile().isDeclarationFile)) continue;
    if (decls.every((d) => d.getSourceFile() === ctx.sourceFile && isModuleScopeDecl(d))) continue;
    return { name };
  }
  return undefined;
}

function methodFreeNamesResolveSameAt(
  ctx: MacroContextImpl,
  method: DictMethod,
  location: ts.Node | undefined
): boolean {
  return methodFreeNameMismatch(ctx, method, location) === undefined;
}

const TYPE_MEANING = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias;

/** The leading identifier of an entity name or property access (`a` of `a.b.C`). */
function leftmostIdentifier(n: ts.Node): ts.Identifier | undefined {
  while (ts.isQualifiedName(n) || ts.isPropertyAccessExpression(n)) {
    n = ts.isQualifiedName(n) ? n.left : n.expression;
  }
  return ts.isIdentifier(n) ? n : undefined;
}

/**
 * Does every name `typeNode` uses resolve, at `location`, as a type (or is it
 * bound inside `typeNode` itself, or named through a non-relative import
 * type)? The check for a type node built by the checker's node builder, which
 * writes a type it can't name accessibly structurally or by a name that
 * isn't in scope (a module-private interface).
 */
function typeNodeResolvesAt(
  ctx: MacroContextImpl,
  typeNode: ts.TypeNode,
  location: ts.Node,
  inScope: readonly string[] = []
): boolean {
  let ok = true;
  const bound = [...inScope];
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isTypeReferenceNode(n)) {
      const id = leftmostIdentifier(n.typeName);
      if (
        !id ||
        (!bound.includes(id.text) &&
          !ctx.typeChecker.resolveName(id.text, location, TYPE_MEANING, false))
      ) {
        ok = false;
        return;
      }
    }
    if (ts.isTypeQueryNode(n)) {
      const id = leftmostIdentifier(n.exprName);
      if (!id || !ctx.typeChecker.resolveName(id.text, location, VALUE_MEANING, false)) {
        ok = false;
        return;
      }
    }
    const typeParameters = (n as { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> })
      .typeParameters;
    const before = bound.length;
    if (typeParameters) bound.push(...typeParameters.map((p) => p.name.text));
    if (ts.isMappedTypeNode(n)) bound.push(n.typeParameter.name.text);
    // An `infer X` binds X in its conditional type's true branch: allowing it
    // for the rest of the conditional is close enough for a node the checker
    // wrote.
    if (ts.isConditionalTypeNode(n)) {
      const collectInfer = (c: ts.Node): void => {
        if (ts.isInferTypeNode(c)) bound.push(c.typeParameter.name.text);
        ts.forEachChild(c, collectInfer);
      };
      collectInfer(n.extendsType);
    }
    ts.forEachChild(n, visit);
    bound.length = before;
  };
  visit(typeNode);
  return ok;
}

/**
 * `symbol`'s type named for `location` (in the file being transformed), with
 * `typeArguments` in place of its own: `P` where the call site imports it,
 * else `import("./ord.js").P` (core's {@link typeToPortableTypeNode}, which
 * writes a specifier this file can use). Undefined when there is no such name
 * — a type parameter, a type private to its module, a namespace member.
 */
function callSiteTypeName(
  ctx: MacroContextImpl,
  symbol: ts.Symbol,
  typeArguments: ts.NodeArray<ts.TypeNode> | undefined,
  location: ts.Node
): ts.TypeNode | undefined {
  const checker = ctx.typeChecker;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  if (
    target.flags & ts.SymbolFlags.TypeParameter ||
    !(target.flags & (ts.SymbolFlags.Type & ~ts.SymbolFlags.TypeParameter))
  ) {
    return undefined;
  }
  const named = typeToPortableTypeNode(
    ctx.program,
    checker,
    ctx.sourceFile,
    checker.getDeclaredTypeOfSymbol(target),
    location
  );
  if (!named) return undefined;
  const f = ctx.factory;
  // Only a reference to the symbol itself is a name for it; the node
  // builder's structural fallback (`{ x: number }` for a private interface)
  // is not, and would be wrong with the original's type arguments.
  if (ts.isImportTypeNode(named) && named.qualifier && !named.isTypeOf) {
    const result = f.updateImportTypeNode(
      named,
      named.argument,
      named.attributes,
      named.qualifier,
      typeArguments,
      false
    );
    return typeNodeResolvesAt(ctx, result, location) ? result : undefined;
  }
  if (ts.isTypeReferenceNode(named)) {
    const result = f.updateTypeReferenceNode(named, named.typeName, typeArguments);
    return typeNodeResolvesAt(ctx, result, location) ? result : undefined;
  }
  return undefined;
}

/**
 * Re-express the type names an inlined method body carries for the call site
 * it now sits at (turf case study, round 2; review 8): `mkP.make(1)` inlined
 * as `({ x: 1 }) as P` where the call site doesn't import `P`. Each type name
 * the METHOD wrote is judged by identity, against the symbol it had where
 * the method is defined (`method.typeSymbols`), never by the printed name:
 *
 * - it resolves to that symbol at `location`: kept;
 * - it resolves to nothing there: named for the call site
 *   (`import("./ord.js").P`, see {@link callSiteTypeName}), its type
 *   arguments re-expressed the same way;
 * - it resolves to another symbol there (a call-site type of the same name):
 *   not inlined.
 *
 * The method's own type parameters (`o as unknown as A`, unbound once its
 * signature is dropped) become their instantiation at `call` (see
 * {@link instantiatedTypeParameters}), else their constraint, else `unknown`
 * — what TypeScript infers for a type parameter it has nothing to infer from
 * (`approximated`: an in-place instance call is then not inlined). A name the method didn't write (from a substituted argument:
 * the caller's own `(a: A) => …`) is left as it is. Never `any`: that leaked
 * into the emitted .d.ts (`p: any`) and hid the expansion from its own type
 * check. Undefined (the caller doesn't inline) when something can't be named
 * at the call site: a type private to the instance's module, a constrained
 * type parameter whose constraint can't be, an import type with a path
 * relative to another file.
 */
function reexpressInlinedTypes(
  ctx: MacroContextImpl,
  expr: ts.Expression,
  method: DictMethod,
  location: ts.Node | undefined,
  /** The inlined call, for the method's type arguments (see above). */
  call?: ts.Node
): ReexpressedInline | undefined {
  const checker = ctx.typeChecker;
  let failed = false;
  let approximated = false;
  const ownTypeParams = methodTypeParameters(method);
  let ownTypeArgs: Map<string, OwnTypeArgument> | undefined;
  const ownTypeArg = (name: string): ts.TypeNode | undefined => {
    ownTypeArgs ??= instantiatedTypeParameters(ctx, method, call, location);
    const arg = ownTypeArgs.get(name);
    if (arg?.approximated) approximated = true;
    return arg?.node && cloneNodeDeep(arg.node);
  };
  // Type parameters declared INSIDE the inlined expression (a nested generic
  // arrow's `<A, B>`) travel with it and still bind their uses there; only
  // the method's own (dropped with its signature) are unbound.
  const inScope: string[] = [];
  const visit = (n: ts.Node): ts.Node => {
    if (failed) return n;
    if (ts.isImportTypeNode(n)) {
      const arg = n.argument;
      const spec =
        ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal) ? arg.literal.text : undefined;
      // A path relative to the instance's file means another module here.
      if (spec === undefined || spec.startsWith(".") || spec.startsWith("/")) {
        failed = true;
        return n;
      }
    }
    if (ts.isTypeReferenceNode(n)) {
      const id = leftmostIdentifier(n.typeName);
      const bound = ts.isIdentifier(n.typeName) && inScope.includes(n.typeName.text);
      const expected = id && method.typeSymbols?.get(id.text);
      if (!bound && id && expected) {
        const actual = location
          ? checker.resolveName(id.text, location, TYPE_MEANING, false)
          : undefined;
        if (
          !actual ||
          !sameSymbol(checker, actual, expected, (e) =>
            warnCheckerFailure(ctx, location, `comparing type '${id.text}' with its declaration`, e)
          )
        ) {
          const typeArguments =
            n.typeArguments &&
            ctx.factory.createNodeArray(n.typeArguments.map((t) => visit(t) as ts.TypeNode));
          const named =
            !actual && location && ts.isIdentifier(n.typeName) && !failed
              ? callSiteTypeName(ctx, expected, typeArguments, location)
              : undefined;
          if (!named) failed = true;
          return named ?? n;
        }
      } else if (
        !bound &&
        ts.isIdentifier(n.typeName) &&
        !n.typeArguments &&
        ownTypeParams.includes(n.typeName.text)
      ) {
        const instantiated = ownTypeArg(n.typeName.text);
        if (!instantiated) failed = true;
        return instantiated ?? n;
      }
    }
    if (ts.isTypeQueryNode(n)) {
      const id = leftmostIdentifier(n.exprName);
      const expected = id && method.typeSymbols?.get(id.text);
      if (id && expected) {
        const actual = location
          ? checker.resolveName(id.text, location, VALUE_MEANING, false)
          : undefined;
        if (
          !actual ||
          !sameSymbol(checker, actual, expected, (e) =>
            warnCheckerFailure(ctx, location, `comparing '${id.text}' with its declaration`, e)
          )
        ) {
          failed = true;
          return n;
        }
      }
    }
    const typeParameters = (n as { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> })
      .typeParameters;
    if (!typeParameters?.length) return ts.visitEachChild(n, visit, ctx.transformContext);
    inScope.push(...typeParameters.map((p) => p.name.text));
    try {
      return ts.visitEachChild(n, visit, ctx.transformContext);
    } finally {
      inScope.length -= typeParameters.length;
    }
  };
  let result: ts.Expression;
  try {
    result = ts.visitNode(expr, visit) as ts.Expression;
  } catch (error) {
    warnCheckerFailure(ctx, location, "naming an inlined method's types at the call site", error);
    return undefined;
  }
  return failed ? undefined : { expr: result, approximated };
}

/** {@link reexpressInlinedTypes}'s result. */
interface ReexpressedInline {
  expr: ts.Expression;
  /**
   * A type parameter of the method was written as its constraint or
   * `unknown`, not as the call instantiates it: the expression may be typed
   * wider than the call was, or not type-check (`(fa as unknown[]).map((x:
   * number) => …)`). An instance call inlined in place is then not inlined.
   */
  approximated: boolean;
}

/** One of a method's own type parameters, as written at a call site. */
interface OwnTypeArgument {
  /** Undefined when it can't be written there. */
  node: ts.TypeNode | undefined;
  /** Its constraint or `unknown`, not the call's instantiation. */
  approximated: boolean;
}

/** The names of `method`'s own type parameters (`<A, B>(fa: …) => …`). */
function methodTypeParameters(method: DictMethod): string[] {
  const fn = method.node as ts.SignatureDeclaration | undefined;
  return fn?.typeParameters?.map((p) => p.name.text) ?? [];
}

/**
 * For each of `method`'s own type parameters, the type node to write in its
 * place at the call site (see {@link reexpressInlinedTypes}): the type the
 * checker instantiates it with at `call`, when it resolves `call` to this
 * method's own signature (by declaration identity) or to the typeclass
 * member it implements with as many type parameters (one for one) — named
 * for the call site by core's {@link typeToPortableTypeNode}; otherwise
 * (`approximated`) its constraint, so named, or, unconstrained, `unknown`.
 * No node for one that can't be written there.
 */
function instantiatedTypeParameters(
  ctx: MacroContextImpl,
  method: DictMethod,
  call: ts.Node | undefined,
  location: ts.Node | undefined
): Map<string, OwnTypeArgument> {
  const out = new Map<string, OwnTypeArgument>();
  const fn = method.node as ts.SignatureDeclaration | undefined;
  if (!fn?.typeParameters?.length) return out;
  const checker = ctx.typeChecker;
  const declared = (method.declaration ?? fn) as ts.SignatureDeclaration;
  const write = (type: ts.Type): ts.TypeNode | undefined => {
    if (!location) return undefined;
    const node = typeToPortableTypeNode(ctx.program, checker, ctx.sourceFile, type, location);
    return node && typeNodeResolvesAt(ctx, node, location) ? node : undefined;
  };
  const real = call && realLocation(call);
  let typeArgs: readonly ts.Type[] | undefined;
  if (real && ts.isCallExpression(real)) {
    const signature = checker.getResolvedSignature(real);
    const declaration = signature?.getDeclaration();
    // The call resolves to this method's own signature (an unannotated
    // instance: identity of the declaration), or to the typeclass member it
    // implements (an annotated one: `Mapper<ArrTag>.map<A, B>`), whose type
    // parameters the method's mirror one for one.
    const sameParameters =
      !!declaration &&
      (declaration === declared ||
        declaration === fn ||
        (declaration as ts.SignatureDeclaration).typeParameters?.length ===
          fn.typeParameters.length);
    if (signature && sameParameters) {
      typeArgs = checker.getTypeArgumentsForResolvedSignature(signature);
    }
  }
  fn.typeParameters.forEach((tp, i) => {
    const instantiated = typeArgs?.[i];
    // The constraint is read from the real declaration's type parameter
    // (`fn` may be a synthetic copy, outside the checker's contract).
    const constraint = declared.typeParameters?.[i]?.constraint;
    if (instantiated) {
      out.set(tp.name.text, { node: write(instantiated), approximated: false });
    } else if (tp.constraint) {
      out.set(tp.name.text, {
        node:
          constraint && !isSyntheticNode(constraint)
            ? write(checker.getTypeFromTypeNode(constraint))
            : undefined,
        approximated: true,
      });
    } else {
      out.set(tp.name.text, {
        node: ctx.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
        approximated: true,
      });
    }
  });
  return out;
}

/** A reference TypeScript narrows by control flow (`x`, `x.y`, `this.x`). */
function isNarrowableReference(e: ts.Expression): boolean {
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  return ts.isPropertyAccessExpression(e) && isNarrowableReference(e.expression);
}

/**
 * Can an inlined instance-method call substitute its arguments as they are?
 * `"no-inline"` when one is a narrowable reference whose type is narrower
 * than its parameter's AND the body reads that parameter more than once: the
 * body's own test (`l != null ? [l.head, l.tail] : undefined`) would then
 * narrow the argument further than it could the parameter — `Nil: null`
 * became `never` and `Nil.head` an error in the expansion's type check (turf
 * case study, round 2). An assertion on each substituted use can't fix that
 * (a test on `(Nil as List<unknown>)` doesn't narrow the next one); it held
 * only as `(Nil as any)`, which leaked `any` into the result's type (review
 * 8). A parameter read once can't be narrowed by its own body, so the call is
 * inlined as usual. Decided by the checker at the real call (assignability of
 * the parameter's type to the argument's); with no real call (an operator
 * rewrite's synthetic one) nothing is checked.
 */
function narrowedArgumentsBlockInlining(
  ctx: MacroContextImpl,
  call: ts.CallExpression,
  method: DictMethod
): boolean {
  const real = realLocation(call);
  const fn = method.node as ts.SignatureDeclaration | undefined;
  if (!real || !ts.isCallExpression(real) || !fn?.parameters) return false;
  const checker = ctx.typeChecker;
  try {
    const signature = checker.getResolvedSignature(real);
    if (!signature) return false;
    return real.arguments.some((arg, i) => {
      const param = fn.parameters[i];
      const paramSymbol = signature.parameters[i];
      if (!param || param.dotDotDotToken || !paramSymbol || !isNarrowableReference(arg)) {
        return false;
      }
      if (!ts.isIdentifier(param.name) || referenceCount(fn, param.name.text) < 2) return false;
      const paramType = checker.getTypeOfSymbolAtLocation(paramSymbol, real);
      return !checker.isTypeAssignableTo(paramType, checker.getTypeAtLocation(arg));
    });
  } catch (error) {
    warnCheckerFailure(ctx, real, "typing an inlined call's arguments", error);
    return true;
  }
}

/**
 * How many times `fn`'s parameters' defaults and body read `name` (a
 * syntactic count — property names and keys aside; a shadowing local counts
 * too, which only over-counts).
 */
function referenceCount(fn: ts.SignatureDeclaration, name: string): number {
  let count = 0;
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isPropertyAccessExpression(n)) {
      visit(n.expression);
      return;
    }
    if (ts.isPropertyAssignment(n)) {
      if (ts.isComputedPropertyName(n.name)) visit(n.name);
      visit(n.initializer);
      return;
    }
    if (ts.isIdentifier(n)) {
      if (n.text === name) count++;
      return;
    }
    ts.forEachChild(n, visit);
  };
  const body = (fn as { body?: ts.Node }).body;
  if (body) visit(body);
  for (const p of fn.parameters) if (p.initializer) visit(p.initializer);
  return count;
}

/**
 * TS9602 for an instance-method call left uninlined because its body uses a
 * name that isn't in scope at the call site: the call goes through the
 * instance, as written. Honors `// @no-specialize` on the call's line or the
 * comment line above it.
 */
function reportFreeNameNotInScope(
  ctx: MacroContextImpl,
  location: ts.Node,
  callee: string,
  name: string
): void {
  if (isMarkedNoSpecialize(location)) return;
  skippedSpecialization(
    ctx,
    location,
    callee,
    `the method's body uses '${name}', which is not in scope here; the call goes through the instance instead`
  );
}

// Only @typesugar/macros' own primitives.ts instances map to the intrinsics
// (whose bodies are reflected from exactly those values). Other typesugar
// packages declare same-named instances with DIFFERENT semantics (e.g.
// @typesugar/fp's NaN-lawful `ordNumber`) — those must be extracted from
// their own source like any user instance, not replaced by the intrinsic.
const TYPESUGAR_PACKAGE_PATH =
  /[\\/](@typesugar[\\/]macros|typesugar[\\/]packages[\\/]macros)[\\/]/;

/**
 * Does this resolved symbol denote typesugar's own primitive instance of that
 * name? When the checker fails on the alias, no (the instance is read from
 * its source like any other, or called through), with a warning.
 */
function isTypesugarPrimitive(ctx: MacroContextImpl, symbol: ts.Symbol, at: ts.Node): boolean {
  let target = symbol;
  if (target.flags & ts.SymbolFlags.Alias) {
    try {
      target = ctx.typeChecker.getAliasedSymbol(target);
    } catch (error) {
      warnCheckerFailure(
        ctx,
        at,
        `checking whether '${symbol.name}' is a primitive instance`,
        error
      );
      return false;
    }
  }
  const decls = target.declarations ?? [];
  return (
    decls.length > 0 &&
    decls.every((d) => TYPESUGAR_PACKAGE_PATH.test(d.getSourceFile().fileName.replace(/\\/g, "/")))
  );
}

/**
 * Resolve the dictionary an `ident.method(...)` call refers to.
 *
 * - A real identifier is resolved by the checker; a synthetic one (inside an
 *   already-inlined body, or emitted by another rewrite) is resolved by name
 *   at `location` — the original call site.
 * - A resolved user declaration is extracted from source (acceptance,
 *   const/mutation, safety and free-symbol checks all apply there). A
 *   resolved typesugar primitive (`eqNumber` imported from @typesugar/…) maps
 *   to its intrinsic.
 * - A name that resolves to nothing can only be a typesugar primitive's
 *   intrinsic (a reference the transformer itself injected). There is no
 *   lookup of user instances by name: a same-named instance in another file
 *   is not this one.
 */
/**
 * The instance registered for exactly the declaration `symbol` resolves to
 * (through an import alias). Registry shape (CLAUDE.md): macros'
 * `getInstanceMethodsForDeclaration` is a WeakMap keyed by program and
 * declaration identity, a cache behind source extraction (which every caller tries
 * first), so it never conflates same-named instances.
 */
function methodsForResolvedDeclaration(
  ctx: MacroContextImpl,
  symbol: ts.Symbol
): DictMethodMap | undefined {
  let target = symbol;
  if (target.flags & ts.SymbolFlags.Alias) {
    try {
      target = ctx.typeChecker.getAliasedSymbol(target);
    } catch (error) {
      warnCheckerFailure(ctx, undefined, `resolving the alias '${symbol.getName()}'`, error);
      return undefined;
    }
  }
  if (!declaringFiles(target).some((file) => mayHaveInstanceMethods(ctx.program, file))) {
    return undefined;
  }
  for (const decl of target.declarations ?? []) {
    const entry = getInstanceMethodsForDeclaration(ctx.program, decl);
    if (entry) return entry;
  }
  return undefined;
}

function resolveDictForIdentifier(
  ctx: MacroContextImpl,
  ident: ts.Identifier,
  location: ts.Node | undefined,
  allowIntrinsics: boolean
): DictMethodMap | undefined {
  const name = ident.text;
  let symbol: ts.Symbol | undefined;
  let extractFrom: ts.Expression | undefined;

  if (!isSyntheticNode(ident) && ident.parent) {
    if (!mayBeInstance(ident)) return undefined;
    try {
      symbol = ctx.typeChecker.getSymbolAtLocation(ident);
    } catch (error) {
      // Decline rather than fall through to the name-keyed registry below:
      // we don't know what `name` really binds to here.
      warnCheckerFailure(ctx, ident, `inlining '${name}' (symbol lookup)`, error);
      return undefined;
    }
    extractFrom = ident;
  } else if (location) {
    // A generated receiver: an import the expansion is adding (an instance
    // found by module scan or through an `import type`, ensureImport'ed by
    // the operator rewrite) resolves to that module's export, so its body can
    // be inlined — and then the import is never injected, because nothing
    // references it (audit/FABLE-AUDIT-2026-11.md F17). Otherwise by name at
    // the call site.
    const pending = ctx.fileBindingCache.getPendingImport(name);
    // A protected alias of a module-scope binding (an `= implicit()` fill-in
    // or other reference emitted where a local shadows the binding's name):
    // the binding it was made for, by symbol (PR #119 review).
    const aliased = pending ? undefined : ctx.fileBindingCache.getModuleAliasTarget(name);
    if (aliased) {
      symbol = aliased;
      if (symbol.flags & ts.SymbolFlags.Alias) {
        try {
          symbol = ctx.typeChecker.getAliasedSymbol(symbol);
        } catch (error) {
          warnCheckerFailure(ctx, location, `inlining '${name}' (the binding it aliases)`, error);
          return undefined;
        }
      }
    } else if (pending) {
      try {
        symbol = moduleExport(ctx, pending.from, pending.symbol);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          symbol = ctx.typeChecker.getAliasedSymbol(symbol);
        }
      } catch (error) {
        warnCheckerFailure(ctx, location, `inlining '${name}' (its pending import)`, error);
        return undefined;
      }
    } else {
      const r = resolveNameAt(ctx, name, location);
      if (r === "error") return undefined;
      if (r) symbol = r;
    }
    if (symbol && isDeclaredOnlyInDefaultLib(symbol)) return undefined;
    const decl = symbol?.declarations?.[0];
    if (decl) {
      const declName = (decl as { name?: ts.Node }).name;
      if (declName && ts.isIdentifier(declName) && !isSyntheticNode(declName)) {
        extractFrom = declName;
      }
    }
  }

  // `console`, `document`: no instance, whatever it is called.
  if (symbol && isDeclaredOnlyInDefaultLib(symbol)) return undefined;
  if (symbol && declaringFiles(symbol).length > 0) {
    const primitive = allowIntrinsics ? getPrimitiveIntrinsicMethods(name) : undefined;
    if (primitive && isTypesugarPrimitive(ctx, symbol, extractFrom ?? location ?? ctx.sourceFile)) {
      return primitive;
    }
    return (
      (extractFrom ? tryExtractInstanceFromSource(ctx, extractFrom) : undefined) ??
      methodsForResolvedDeclaration(ctx, symbol)
    );
  }

  // Unresolvable at a known location, or a synthetic receiver with no real
  // location to resolve it at (another rewrite's output): only a typesugar
  // primitive's intrinsic, which the transformer itself names. A user
  // instance is found through its declaration, never by name.
  return allowIntrinsics ? getPrimitiveIntrinsicMethods(name) : undefined;
}

/** {@link instanceMethodsOf}'s answers, per file being transformed: each reads a whole instance. */
const instanceMethods = new WeakMap<MacroContextImpl, Map<ts.Symbol, DictMethodMap | undefined>>();

/** How `inlineMethod` finds the instances that a method's declaration names. */
function instanceMethodsOf(ctx: MacroContextImpl): InlineOptions["methodsOf"] {
  let known = instanceMethods.get(ctx);
  if (!known) instanceMethods.set(ctx, (known = new Map()));
  const answers = known;
  return (name) => {
    const symbol = valueSymbolOf(ctx, name);
    if (!symbol) return undefined;
    if (!answers.has(symbol)) {
      answers.set(symbol, resolveDictForIdentifier(ctx, name, undefined, true));
    }
    return answers.get(symbol);
  };
}

// ---------------------------------------------------------------------------
// Function body resolution
// ---------------------------------------------------------------------------

function resolveBodyFromSymbol(
  typeChecker: ts.TypeChecker,
  node: ts.Node,
  onFailure?: (error: unknown) => void
): ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | undefined {
  try {
    const symbol = typeChecker.getSymbolAtLocation(node);
    if (!symbol) return undefined;

    for (const decl of declarationsWithCode(symbol)) {
      if (ts.isVariableDeclaration(decl) && decl.initializer) {
        if (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) {
          return decl.initializer;
        }
      }
      if (ts.isFunctionDeclaration(decl) && decl.body) {
        return decl;
      }
    }
  } catch (error) {
    // No body: the call keeps dictionary passing (always correct); the
    // caller is told, to warn.
    onFailure?.(error);
    return undefined;
  }
  return undefined;
}

/**
 * Was the callee brought into this file by an import (an alias symbol)?
 * Auto-specialization does not follow imports ({@link resolveBodyFromSymbol}),
 * so TS9602 says that instead of advising a different declaration form.
 * A checker failure here answers false (the generic message); the same
 * lookup failing in resolveAutoSpecFunctionBody has already warned.
 */
function isImportedCallee(typeChecker: ts.TypeChecker, fnExpr: ts.Expression): boolean {
  if (isSyntheticNode(fnExpr)) return false;
  try {
    const symbol = typeChecker.getSymbolAtLocation(fnExpr);
    return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  } catch {
    return false;
  }
}

/**
 * The function a call's callee denotes, if its body can be read. `onFailure`
 * is told when the checker fails resolving it (the call is then not
 * specialized).
 */
export function resolveAutoSpecFunctionBody(
  typeChecker: ts.TypeChecker,
  fnExpr: ts.Expression,
  onFailure?: (error: unknown) => void
): ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | undefined {
  if (ts.isArrowFunction(fnExpr) || ts.isFunctionExpression(fnExpr)) {
    return fnExpr;
  }
  if (ts.isIdentifier(fnExpr) || ts.isPropertyAccessExpression(fnExpr)) {
    return resolveBodyFromSymbol(typeChecker, fnExpr, onFailure);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Dictionary call rewriting
// ---------------------------------------------------------------------------

/**
 * Inline the instances for the dictionary calls of a specialized copy's body:
 * `F.method(...)` with `F` a dictionary parameter, and an operator the
 * operator rewrite dispatches to one (`a + b` on `a: A` with `F: Calc<A>` in
 * scope is `F.add(a, b)`: {@link dictionaryOperatorDispatch}). The body is
 * the callee's SOURCE, where the operator is still written, so it is decided
 * here, on the real node, with the callee file's own activation. An operator
 * whose operands may be nullish is left as an uninlined `F.method(...)` call,
 * so the leftover-use check declines the specialization (the rewrite guards
 * that call, which this copy doesn't reproduce); for a binding that isn't a
 * dictionary parameter, `declined` says so. An operator on any other binding
 * in scope (`const { calc } = holder`) becomes the call the rewrite emits.
 */
export function rewriteDictCallsForAutoSpec(
  ctx: MacroContextImpl,
  node: ts.Node,
  dictParamMap: Map<string, DictMethodMap>,
  /** The call site the specialization is for: where inlined type names must resolve. */
  location?: ts.Node,
  /**
   * The function `node` is the body of: the names it binds and whether it is
   * `async`. Given, `return D.m(...)` whose method body can't become an
   * expression is inlined as statements (see inlineMethodAsStatements).
   */
  enclosing?: { bindings: ReadonlySet<string> },
  /**
   * Set when the copy can't be specialized: an operator dispatched to a
   * binding that isn't a dictionary parameter, on operands that may be
   * nullish (the rewrite guards that call; no leftover use would show it).
   */
  declined?: { value: boolean }
): ts.Node {
  /** `return D.m(args)` as `m`'s statements, or undefined to leave it to the expression path. */
  function inlineReturnedCall(ret: ts.ReturnStatement): ts.Block | undefined {
    if (!enclosing || !ret.expression) return undefined;
    let call: ts.Expression = ret.expression;
    while (ts.isParenthesizedExpression(call)) call = call.expression;
    if (
      !ts.isCallExpression(call) ||
      !ts.isPropertyAccessExpression(call.expression) ||
      !ts.isIdentifier(call.expression.expression)
    ) {
      return undefined;
    }
    const method = dictParamMap
      .get(call.expression.expression.text)
      ?.methods.get(call.expression.name.text);
    if (!method) return undefined;
    // The expression inliner goes first; this is only for what it declines.
    // Except an `async` method, which it only applies in place as an async
    // arrow: here its body's arguments are substituted too.
    const isAsync = !!(
      method.node &&
      (ts.isArrowFunction(method.node) || ts.isFunctionExpression(method.node)
        ? method.node.modifiers
        : ts.isMethodDeclaration(method.node as ts.Node)
          ? (method.node as unknown as ts.MethodDeclaration).modifiers
          : undefined
      )?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    );
    const args = visitArguments(call.arguments);
    const options = { methodsOf: instanceMethodsOf(ctx) };
    if (!isAsync && inlineMethod(ctx, method, args, options)) return undefined;
    const statements = inlineMethodAsStatements(ctx, method, args, enclosing);
    if (!statements) return undefined;
    // Type names in the body are re-expressed for the call site the same way
    // as an inlined expression's, through a throwaway arrow around them.
    const f = ctx.factory;
    const wrapped = f.createArrowFunction(
      undefined,
      undefined,
      [],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(statements, true)
    );
    const reexpressed = reexpressInlinedTypes(ctx, wrapped, method, location, call)?.expr;
    if (!reexpressed || !ts.isArrowFunction(reexpressed) || !ts.isBlock(reexpressed.body)) {
      return undefined;
    }
    return preserveSourceMap(f.createBlock(reexpressed.body.statements, true), ret);
  }

  const factory = ctx.factory;

  /** A call's arguments with their dictionary calls and operators rewritten. */
  function visitArguments(args: readonly ts.Expression[]): ts.Expression[] {
    return args.map((a) => ts.visitNode(a, visit) as ts.Expression);
  }

  /** `methods.method(args)` inlined (at the source node `site`), or undefined. */
  function inlineDictCall(
    dictMethods: DictMethodMap,
    methodName: string,
    args: ts.Expression[],
    site: ts.Node
  ): ts.Expression | undefined {
    const method = dictMethods.methods.get(methodName);
    if (!method) return undefined;
    const inlined = inlineMethod(ctx, method, args, { methodsOf: instanceMethodsOf(ctx) });
    // A type the body names that can't be written at the call site:
    // the call stays a dictionary call (and the leftover-use check of
    // inlineAutoSpecializeForHoisting then declines the specialization).
    // In a hoisted specialization a method type parameter the call
    // doesn't instantiate (a dictionary parameter typed `any`) is
    // written `unknown`: the specialized function's own return type is
    // the call's when it was declared in terms of its type parameters.
    const reexpressed =
      inlined && reexpressInlinedTypes(ctx, inlined, method, location, site)?.expr;
    return reexpressed ? preserveSourceMap(reexpressed, site) : undefined;
  }

  function visit(n: ts.Node): ts.Node {
    if (ts.isReturnStatement(n)) {
      const block = inlineReturnedCall(n);
      if (block) return block;
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression)
    ) {
      const dictMethods = dictParamMap.get(n.expression.expression.text);
      if (dictMethods) {
        // The arguments first, on their real nodes: the inliner copies them,
        // and an operator in a copy (`s.show(a + b)`) is no longer decided.
        // The result is not visited again, so an operator call left
        // uninlined on purpose (nullable operands) stays a leftover use.
        const args = visitArguments(n.arguments);
        const mapped = inlineDictCall(dictMethods, n.expression.name.text, args, n);
        return mapped ?? factory.updateCallExpression(n, n.expression, n.typeArguments, args);
      }
    }

    if ((ts.isBinaryExpression(n) || ts.isPrefixUnaryExpression(n)) && !isSyntheticNode(n)) {
      const sourceFile = n.getSourceFile();
      const dispatch = dictionaryOperatorDispatch(
        ctx,
        n,
        activatedOperatorTypeclasses(ctx.program, sourceFile),
        {
          optedOut: (at) =>
            isInOptedOutScope(sourceFile, at, globalResolutionScope, "operators") ||
            isInOptedOutScope(sourceFile, at, globalResolutionScope, "extensions"),
          warn: (at, message) => ctx.reportWarning(at, message),
        }
      );
      if (dispatch) {
        // A binding that isn't a specialized dictionary parameter (a local
        // `const { calc } = holder`) keeps the call the rewrite would emit:
        // the copied body is the source, where the operator is still native.
        const dictMethods = dictParamMap.get(dispatch.binding);
        if (dispatch.nullable && !dictMethods && declined) declined.value = true;
        // The operands first, on their real nodes (an operand may be an
        // operator itself); the inlined result is not visited again.
        const args = (ts.isBinaryExpression(n) ? [n.left, n.right] : [n.operand]).map(
          (a) => ts.visitNode(a, visit) as ts.Expression
        );
        const mapped =
          dispatch.nullable || !dictMethods
            ? undefined
            : inlineDictCall(dictMethods, dispatch.method, args, n);
        return (
          mapped ??
          factory.createCallExpression(
            factory.createPropertyAccessExpression(
              factory.createIdentifier(dispatch.binding),
              dispatch.method
            ),
            undefined,
            args
          )
        );
      }
    }

    return ts.visitEachChild(n, visit, ctx.transformContext);
  }

  return ts.visitNode(node, visit) as ts.Node;
}

/** Is any dictionary parameter still referenced in `node`? */
function dictParamStillUsed(node: ts.Node, dictParamMap: Map<string, DictMethodMap>): boolean {
  let used = false;
  const scan = (n: ts.Node): void => {
    if (used) return;
    if (ts.isIdentifier(n) && dictParamMap.has(n.text)) {
      used = true;
      return;
    }
    if (ts.isPropertyAccessExpression(n)) {
      scan(n.expression);
      return;
    }
    ts.forEachChild(n, scan);
  };
  scan(node);
  return used;
}

// ---------------------------------------------------------------------------
// Hoisting for auto-specialization
// ---------------------------------------------------------------------------

export function inlineAutoSpecializeForHoisting(
  ctx: MacroContextImpl,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  instanceArgs: { index: number; name: string; methods: DictMethodMap }[],
  _fnName: string,
  /**
   * The call's types for the annotations that name the function's type
   * parameters (see {@link instantiatedAnnotations}): the hoisted copy has no
   * type parameters, so `a: A` becomes `a: Feature`. Without them such an
   * annotation is dropped, which leaves the parameter implicitly `any`.
   */
  instantiated?: InstantiatedAnnotations,
  /** The call site (see {@link rewriteDictCallsForAutoSpec}). */
  location?: ts.Node
): ts.Expression | undefined {
  const params = Array.from(fn.parameters);
  if (params.length === 0) return undefined;

  const dictParamMap = new Map<string, DictMethodMap>();
  const dictParamIndices = new Set<number>();

  for (const instArg of instanceArgs) {
    if (instArg.index < params.length) {
      const param = params[instArg.index];
      const paramName = ts.isIdentifier(param.name) ? param.name.text : undefined;
      if (paramName) {
        dictParamMap.set(paramName, instArg.methods);
        dictParamIndices.add(instArg.index);
      }
    }
  }

  if (dictParamMap.size === 0) return undefined;

  const body = ts.isFunctionDeclaration(fn) ? fn.body : fn.body;
  if (!body) return undefined;

  // `F.method(...)` is matched by name: a nested binding named like a dict
  // parameter would make that match wrong.
  const bound = new Set<string>();
  collectBindingNames(body, bound);
  for (const p of params) if (p.initializer) collectBindingNames(p.initializer, bound);
  for (const name of dictParamMap.keys()) if (bound.has(name)) return undefined;

  const enclosingBindings = new Set<string>();
  collectBindingNames(body, enclosingBindings);
  for (const p of params) collectBindingNames(p, enclosingBindings);
  const enclosing = { bindings: enclosingBindings };
  const declined = { value: false };
  let specializedBody = rewriteDictCallsForAutoSpec(
    ctx,
    body,
    dictParamMap,
    location,
    ts.isBlock(body) ? enclosing : undefined,
    declined
  );
  // A concise arrow body `=> D.m(...)` whose call the expression inliner
  // declines is `{ return D.m(...); }` to the statement inliner.
  if (!ts.isBlock(body) && dictParamStillUsed(specializedBody, dictParamMap)) {
    const asBlock = ctx.factory.createBlock([ctx.factory.createReturnStatement(body)], true);
    specializedBody = rewriteDictCallsForAutoSpec(
      ctx,
      asBlock,
      dictParamMap,
      location,
      enclosing,
      declined
    );
  }
  if (declined.value) return undefined;

  // Collect type parameter names that become unresolvable once stripped
  const fnTypeParamNames = new Set<string>();
  const typeParams =
    ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)
      ? fn.typeParameters
      : undefined;
  if (typeParams) {
    for (const tp of typeParams) fnTypeParamNames.add(tp.name.text);
  }

  // An annotation that names a type parameter gets the call's type instead
  // (or, with none known, is dropped).
  const remainingParams = params
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => !dictParamIndices.has(i))
    .map(({ p, i }) => {
      if (p.type && fnTypeParamNames.size > 0 && typeNodeRefsAny(p.type, fnTypeParamNames)) {
        return ctx.factory.createParameterDeclaration(
          undefined,
          p.dotDotDotToken,
          p.name,
          p.questionToken,
          instantiated?.params.get(i),
          p.initializer
        );
      }
      return p;
    });
  // The return type is inferred from the body, unless the declared one names
  // a type parameter (`: A`): then it is the call's (`: Feature`), so the
  // call's type is what it was.
  const returnType = instantiated?.returnType;

  const modifiers = fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    ? [ctx.factory.createModifier(ts.SyntaxKind.AsyncKeyword)]
    : undefined;
  const specialized = ctx.factory.createArrowFunction(
    modifiers,
    undefined,
    remainingParams,
    returnType,
    ctx.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    specializedBody as ts.ConciseBody
  );

  // Every use of a dictionary parameter must have been rewritten away: one
  // left over (passed to a helper, a method we couldn't inline, …) would be
  // an unbound identifier once the parameter is removed.
  let leftover = false;
  forEachMethodFreeReference(specialized, (id) => {
    if (dictParamMap.has(id.text)) leftover = true;
  });
  if (leftover) return undefined;

  return specialized;
}

/** Type annotations of a hoisted specialization, instantiated at one call. */
export interface InstantiatedAnnotations {
  /** By parameter index: the call's type for a parameter annotated with a type parameter. */
  params: Map<number, ts.TypeNode>;
  /** The call's return type, when the declared one names a type parameter. */
  returnType?: ts.TypeNode;
  /** The instantiated types' text, for the specialization cache key. */
  key: string[];
}

/**
 * The call's types for the annotations of `fn` that name its type parameters:
 * `dup<A>(a: A, C: Clone<A> = implicit()): A` called as `dup(sample)` gives
 * `a: Feature` and `: Feature`; `tag<A, B>(...): [A, B]` gives `[Feature,
 * number]`. Each type parameter's type at this call is read from the
 * checker's resolved signature at the ORIGINAL call (a real node: CLAUDE.md,
 * never the checker on a synthetic one), by matching each parameter's
 * declared type against its type at the call ({@link bindTypeParameters}),
 * and substituted into the annotations.
 *
 * An annotation that names a type parameter whose type isn't known (or can't
 * be written as a type node at the call) is left out of the result, and the
 * copy drops it, as it always did. Undefined when there is nothing to
 * instantiate, or no real call to read the types at.
 */
function instantiatedAnnotations(
  ctx: MacroContextImpl,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  call: ts.Node | undefined,
  dictParamIndices: ReadonlySet<number>
): InstantiatedAnnotations | undefined {
  const typeParamNames = new Set((fn.typeParameters ?? []).map((tp) => tp.name.text));
  if (typeParamNames.size === 0) return undefined;
  const named = fn.parameters
    .map((p, i) => ({ p, i }))
    .filter(
      ({ p, i }) => !dictParamIndices.has(i) && p.type && typeNodeRefsAny(p.type, typeParamNames)
    );
  const returnNamed = !!fn.type && typeNodeRefsAny(fn.type, typeParamNames);
  if (named.length === 0 && !returnNamed) return undefined;
  if (!call || !ts.isCallExpression(call)) return undefined;

  const checker = ctx.typeChecker;
  try {
    const sig = checker.getResolvedSignature(call);
    if (!sig) return undefined;
    // Each type parameter's type at this call.
    const bound = new Map<string, ts.Type>();
    fn.parameters.forEach((p, i) => {
      if (!p.type || p.dotDotDotToken || !sig.parameters[i]) return;
      const t = checker.getTypeOfSymbolAtLocation(sig.parameters[i], call);
      bindTypeParameters(
        checker,
        p.type,
        p.questionToken ? checker.getNonNullableType(t) : t,
        typeParamNames,
        bound
      );
    });
    const byName = new Map<string, ts.TypeNode>();
    const key: string[] = [];
    const unconstrained = new Set(
      (fn.typeParameters ?? []).filter((tp) => !tp.constraint).map((tp) => tp.name.text)
    );
    for (const [name, inferred] of bound) {
      // `myEq(eq, 1, 2)` infers `T = 1 | 2`; the copy takes `number`, so calls
      // with other numbers share it. A constrained parameter keeps its literal
      // type, which the body may rely on.
      const t = unconstrained.has(name) ? checker.getBaseTypeOfLiteralType(inferred) : inferred;
      const node = typeNodeAt(checker, ctx.factory, t, call);
      if (!node) continue;
      byName.set(name, node);
      key.push(`${name}=${checker.typeToString(t)}`);
    }
    const substitute = (n: ts.TypeNode): ts.TypeNode | undefined => {
      let missing = false;
      const visit = (node: ts.Node): ts.Node => {
        if (
          ts.isTypeReferenceNode(node) &&
          ts.isIdentifier(node.typeName) &&
          !node.typeArguments &&
          typeParamNames.has(node.typeName.text)
        ) {
          const replacement = byName.get(node.typeName.text);
          if (!replacement) missing = true;
          return replacement ?? node;
        }
        return ts.visitEachChild(node, visit, ctx.transformContext);
      };
      const result = ts.visitNode(n, visit) as ts.TypeNode;
      // A copy with no positions: the annotation may come from another file.
      return missing ? undefined : cloneNodeDeep(result);
    };
    const out: InstantiatedAnnotations = { params: new Map(), key };
    for (const { p, i } of named) {
      const node = substitute(p.type!);
      if (node) out.params.set(i, node);
    }
    if (returnNamed) out.returnType = substitute(fn.type!);
    return out;
  } catch (error) {
    warnCheckerFailure(ctx, call, "typing an auto-specialized copy (resolved signature)", error);
    return undefined;
  }
}

/**
 * Learn the type parameters in `declared` (a parameter's annotation) from
 * `actual` (that parameter's type at the call): `A` from `a: A`, from `xs:
 * A[]`, from `x: A | null`, and from a function type's parameters and return
 * type (`parse: (s: string) => A | null`). A shape it doesn't know teaches
 * nothing; the first binding of a name wins.
 */
function bindTypeParameters(
  checker: ts.TypeChecker,
  declared: ts.TypeNode,
  actual: ts.Type,
  names: ReadonlySet<string>,
  out: Map<string, ts.Type>
): void {
  if (ts.isParenthesizedTypeNode(declared)) {
    bindTypeParameters(checker, declared.type, actual, names, out);
  } else if (
    ts.isTypeReferenceNode(declared) &&
    ts.isIdentifier(declared.typeName) &&
    !declared.typeArguments &&
    names.has(declared.typeName.text)
  ) {
    if (!out.has(declared.typeName.text)) out.set(declared.typeName.text, actual);
  } else if (ts.isArrayTypeNode(declared)) {
    const elem = arrayElement(checker, actual);
    if (elem) bindTypeParameters(checker, declared.elementType, elem, names, out);
  } else if (ts.isUnionTypeNode(declared)) {
    // `A | null` / `A | undefined`: the one generic member is the rest of `actual`.
    const generic = declared.types.filter((m) => typeNodeRefsAny(m, names));
    const nullish = declared.types.every(
      (m) =>
        generic.includes(m) ||
        m.kind === ts.SyntaxKind.UndefinedKeyword ||
        (ts.isLiteralTypeNode(m) && m.literal.kind === ts.SyntaxKind.NullKeyword)
    );
    if (generic.length === 1 && nullish) {
      bindTypeParameters(checker, generic[0], checker.getNonNullableType(actual), names, out);
    }
  } else if (ts.isFunctionTypeNode(declared)) {
    const sig = actual.getCallSignatures()[0];
    if (!sig) return;
    declared.parameters.forEach((p, i) => {
      const ps = sig.parameters[i];
      if (p.type && ps && !p.dotDotDotToken) {
        const decl = ps.valueDeclaration;
        bindTypeParameters(
          checker,
          p.type,
          decl ? checker.getTypeOfSymbolAtLocation(ps, decl) : checker.getTypeOfSymbol(ps),
          names,
          out
        );
      }
    });
    bindTypeParameters(checker, declared.type, sig.getReturnType(), names, out);
  }
}

function arrayElement(checker: ts.TypeChecker, t: ts.Type): ts.Type | undefined {
  const name = t.symbol?.name;
  return (name === "Array" || name === "ReadonlyArray") && (t as ts.TypeReference).target
    ? checker.getTypeArguments(t as ts.TypeReference)[0]
    : undefined;
}

/**
 * `t` as a type node that means `t` at `location`, or undefined. A generic
 * instantiated with exactly its defaults is written by its bare name when that
 * name resolves to it here (`Feature`, not `Feature<Geometry, ...>`: TS 5.9's
 * node builder gives up when `Geometry` has no name in scope, and TS 6 writes
 * `import("geojson").Geometry`). Anything else goes through the checker's
 * node builder.
 */
function typeNodeAt(
  checker: ts.TypeChecker,
  f: ts.NodeFactory,
  t: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  return (
    bareDefaultInstantiation(checker, f, t, location) ??
    checker.typeToTypeNode(t, location, ts.NodeBuilderFlags.NoTruncation)
  );
}

function bareDefaultInstantiation(
  checker: ts.TypeChecker,
  f: ts.NodeFactory,
  t: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  const sym = t.aliasSymbol ?? t.symbol;
  // `Array<T>` has none: that is known without its declaration, in a large file of the library.
  const [first] = (!t.aliasSymbol && (t as ts.TypeReference).target?.localTypeParameters) || [];
  if (first && !checker.getDefaultFromTypeParameter(first)) return undefined;
  const decl = sym?.declarations?.find(
    (d): d is ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.ClassDeclaration =>
      (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) &&
      (d.typeParameters?.length ?? 0) > 0
  );
  const params = decl?.typeParameters;
  if (!sym || !params || !params.every((tp) => tp.default)) return undefined;
  const args = t.aliasSymbol
    ? t.aliasTypeArguments
    : (t as ts.TypeReference).target
      ? checker.getTypeArguments(t as ts.TypeReference)
      : undefined;
  if (!args || args.length < params.length) return undefined;
  const same = (a: ts.Type, b: ts.Type) =>
    checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
  if (!params.every((tp, i) => same(args[i], checker.getTypeFromTypeNode(tp.default!)))) {
    return undefined;
  }
  let inScope = checker.resolveName(sym.name, location, ts.SymbolFlags.Type, false);
  if (inScope && inScope.flags & ts.SymbolFlags.Alias) inScope = checker.getAliasedSymbol(inScope);
  return inScope === sym ? f.createTypeReferenceNode(sym.name) : undefined;
}

/** Every binding name (variables, parameters, function/class names, catch vars) declared within `node`. */
function collectBindingNames(node: ts.Node, out: Set<string>): void {
  const addName = (name: ts.BindingName | undefined): void => {
    if (!name) return;
    if (ts.isIdentifier(name)) {
      out.add(name.text);
      return;
    }
    for (const el of name.elements) if (ts.isBindingElement(el)) addName(el.name);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) addName(n.name);
    else if (
      (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassLike(n)) &&
      n.name &&
      ts.isIdentifier(n.name)
    ) {
      out.add(n.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
}

function typeNodeRefsAny(typeNode: ts.TypeNode, names: ReadonlySet<string>): boolean {
  let found = false;
  function visit(node: ts.Node): void {
    if (found) return;
    if (
      ts.isTypeReferenceNode(node) &&
      ts.isIdentifier(node.typeName) &&
      names.has(node.typeName.text)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(typeNode);
  return found;
}

// ---------------------------------------------------------------------------
// Auto-specialization entry point
// ---------------------------------------------------------------------------

/** Is `type` an application of a known typeclass, such as `Eq<string>`? */
function isTypeclassType(ctx: MacroContextImpl, type: ts.Type): boolean {
  // The typeclass by declaration (PEP-060 item 13), not its name.
  const symbol = followTypeclassSymbol(ctx.typeChecker, type.aliasSymbol ?? type.getSymbol());
  return !!symbol && getOpMapForTypeclass(ctx.program, { name: symbol.name, symbol }) !== undefined;
}

/**
 * Does `call` make an instance from other instances (`eqSet(eqString)`) once,
 * when the module loads? That is how an instance for a container type is
 * written, so TS9602 on a package's function would only be noise. Inside a
 * function the call makes a new one each time, which is worth reporting.
 */
function makesInstance(ctx: MacroContextImpl, call: ts.CallExpression): boolean {
  if (isSyntheticNode(call)) return false;
  for (let node: ts.Node = call; node.parent; node = node.parent) {
    // A field's initial value is computed for each object, unless it is static.
    const isField =
      ts.isPropertyDeclaration(node) &&
      !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static);
    if (isField || ts.isFunctionLike(node)) return false;
  }
  try {
    return isTypeclassType(ctx, ctx.typeChecker.getTypeAtLocation(call));
  } catch (error) {
    warnCheckerFailure(ctx, call, "auto-specialization (the type a call returns)", error);
    return false;
  }
}

/**
 * Is `arg` an identifier for a value declared ONLY in .d.ts files (an instance
 * imported from a compiled package) that is a typeclass instance -- its
 * declaration carries `@impl`, or its type is a known typeclass
 * (`Functor<OptionF>`, `Pretty<number>`)? This check keeps ordinary
 * declaration-only values (config objects, lib globals) from producing noise.
 */
function isDeclarationOnlyTypeclassInstance(
  ctx: MacroContextImpl,
  arg: ts.Expression,
  callLocation: ts.Node | undefined
): boolean {
  let e = arg;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
  if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return false;
  try {
    const checker = ctx.typeChecker;
    // An argument `= implicit()` filled in is a generated reference with no
    // position: resolve it by name where the call is (its import, or a local
    // binding), then read a companion path's members off that symbol.
    let sym = isSyntheticNode(e)
      ? callLocation && resolveGeneratedReference(ctx, e, callLocation)
      : checker.getSymbolAtLocation(e);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const files = sym ? declaringFiles(sym) : [];
    if (files.length === 0 || !files.every((f) => f.isDeclarationFile)) return false;
    if (isDeclaredOnlyInDefaultLib(sym!)) return false;
    // Typed as a known typeclass (`Functor<OptionF>`) ...
    const type = isSyntheticNode(e) ? checker.getTypeOfSymbol(sym!) : checker.getTypeAtLocation(e);
    if (isTypeclassType(ctx, type)) return true;
    // ... or marked as an instance in its declaration (`/** @impl Schema<...> */`
    // survives into the emitted .d.ts).
    const isMarked = (d: ts.Declaration) =>
      ts.getJSDocTags(d).some((t) => t.tagName.text === "impl");
    return files.some((f) => f.text.includes("@impl")) && sym!.declarations!.some(isMarked);
  } catch (error) {
    warnCheckerFailure(ctx, arg, "auto-specialization (declaration-only instance check)", error);
    return false;
  }
}

/**
 * The symbol a generated reference (`ordNumber`, `Point.Eq`) names at
 * `location`: its first segment resolved by name in that scope (as the
 * emitted code will be), the rest read as exported members.
 */
function resolveGeneratedReference(
  ctx: MacroContextImpl,
  e: ts.Identifier | ts.PropertyAccessExpression,
  location: ts.Node
): ts.Symbol | undefined {
  if (ts.isIdentifier(e)) {
    // An import the expansion is adding (`import { ordNumber } from
    // "@typesugar/std"`): the export of that module.
    const pending = ctx.fileBindingCache.getPendingImport(e.text);
    if (pending) return moduleExport(ctx, pending.from, pending.symbol);
    const r = resolveNameAt(ctx, e.text, location);
    return r === "error" ? undefined : r;
  }
  if (!ts.isIdentifier(e.expression) && !ts.isPropertyAccessExpression(e.expression)) {
    return undefined;
  }
  let base = resolveGeneratedReference(ctx, e.expression, location);
  if (base && base.flags & ts.SymbolFlags.Alias) base = ctx.typeChecker.getAliasedSymbol(base);
  return base?.exports?.get(ts.escapeLeadingUnderscores(e.name.text));
}

/** The export `name` of the module `specifier` resolves to from this file. */
function moduleExport(
  ctx: MacroContextImpl,
  specifier: string,
  name: string
): ts.Symbol | undefined {
  // The file's own import of that module, if it has one (it does for the
  // usual `import type { Ord } from "@typesugar/std"`); else module
  // resolution through the program's host.
  let moduleSymbol: ts.Symbol | undefined;
  for (const stmt of ctx.sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === specifier
    ) {
      moduleSymbol = ctx.typeChecker.getSymbolAtLocation(stmt.moduleSpecifier);
      if (moduleSymbol) break;
    }
  }
  if (!moduleSymbol) {
    // Through the program's own host, as the program resolves its imports.
    const file = resolveModuleInProgram(ctx.program, specifier, ctx.sourceFile);
    moduleSymbol = file && ctx.typeChecker.getSymbolAtLocation(file);
  }
  if (!moduleSymbol) return undefined;
  return ctx.typeChecker.getExportsOfModule(moduleSymbol).find((s) => s.name === name);
}

const symbolIds = new WeakMap<ts.Symbol, number>();
let nextSymbolId = 0;

/**
 * A stable, unique-per-symbol id for cache keys. Not the checker's internal
 * `symbol.id`: that is 0 until something asks the checker for it, so two
 * functions not yet given one would share a specialization, and one function
 * would change key once it got one.
 */
function stableSymbolId(sym: ts.Symbol): number {
  let id = symbolIds.get(sym);
  if (id === undefined) {
    id = nextSymbolId++;
    symbolIds.set(sym, id);
  }
  return id;
}

/** A stable identity for the instance an argument denotes (its resolved declaration). */
function instanceIdentity(ctx: MacroContextImpl, arg: ts.Expression, fallback: string): string {
  let e = arg;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
  if (ts.isCallExpression(e)) e = e.expression;
  if (!isSyntheticNode(e)) {
    try {
      let sym = ctx.typeChecker.getSymbolAtLocation(e);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = ctx.typeChecker.getAliasedSymbol(sym);
      if (sym) return `#${stableSymbolId(sym)}`;
    } catch (error) {
      // Never share a cache entry by bare name when the identity is unknown:
      // two different same-named instances would get one specialization.
      warnCheckerFailure(ctx, e, `sharing a specialization for '${fallback}'`, error);
      return `unresolved:${nextSymbolId++}`;
    }
  }
  return `name:${fallback}`;
}

/** {@link whyNotCopied} by function, per program: asked at every call of the function. */
const notCopiedReasons = new WeakMap<ts.Program, WeakMap<ts.Node, string | undefined>>();

/**
 * Why a specialized copy of `fn`, a function of this file, would not do what
 * `fn` does (see `rewrittenSyntax` in @typesugar/macros), as the clause of a
 * message, or undefined when it would. An `= implicit()` default is no
 * reason: the call has filled that parameter in. An operator that calls one of
 * the function's own dictionaries is rewritten in the copied body only, not in
 * a parameter's default.
 */
function whyNotCopied(
  ctx: MacroContextImpl,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration
): string | undefined {
  let reasons = notCopiedReasons.get(ctx.program);
  if (!reasons) notCopiedReasons.set(ctx.program, (reasons = new WeakMap()));
  if (reasons.has(fn)) return reasons.get(fn);

  const cache = new Map<string, MacroDefinition | null>();
  const isMacro = (callee: ts.Node, name: string): boolean =>
    (["expression", "tagged-template"] as const).some(
      (kind) =>
        resolveMacroFromSymbol(
          ctx.typeChecker,
          ctx.sourceFile,
          cache,
          callee,
          name,
          kind,
          undefined,
          ctx.program
        ) !== undefined
    );
  const host = { typeChecker: ctx.typeChecker, program: ctx.program, isMacro };
  const onFailure = (at: ts.Node, error: unknown): void =>
    warnCheckerFailure(ctx, at, "specializing the function this is in", error);
  let reason: string | undefined;
  for (const { name, initializer } of fn.parameters) {
    reason ??= rewrittenSyntax(host, name, onFailure); // `{ same = a === b }`
    if (!initializer || isImplicitDefault(initializer, ctx.typeChecker)) continue;
    reason ??= rewrittenSyntax(host, initializer, onFailure);
  }
  reason ??= fn.body && rewrittenSyntax({ ...host, fillsDictionaries: true }, fn.body, onFailure);
  reasons.set(fn, reason);
  return reason;
}

/**
 * Does the callee use its own receiver/activation (`this`, `super`,
 * `arguments`, `new.target`) outside nested non-arrow functions? The hoisted
 * specialization is an arrow at the call site, where those mean something
 * else. (`await` is fine: the specialization keeps `async`.)
 */
function calleeUsesReceiver(
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration
): boolean {
  let depends = false;
  const visit = (n: ts.Node): void => {
    if (depends) return;
    if (
      n.kind === ts.SyntaxKind.ThisKeyword ||
      n.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isMetaProperty(n) ||
      (ts.isIdentifier(n) && n.text === "arguments")
    ) {
      depends = true;
      return;
    }
    if (ts.isPropertyAccessExpression(n)) {
      visit(n.expression);
      return;
    }
    if (
      ts.isFunctionExpression(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isClassLike(n) ||
      ts.isAccessor(n)
    ) {
      return;
    }
    ts.forEachChild(n, visit);
  };
  for (const p of fn.parameters) visit(p);
  if (fn.body) visit(fn.body);
  return depends;
}

/**
 * Do the callee's free identifiers resolve, at the call site (which is where
 * the specialization gets hoisted), to the same declarations they resolve to
 * inside the callee? A caller-local with the same name would otherwise
 * capture them (core#9).
 */
function calleeFreeNamesResolveSameAt(
  ctx: MacroContextImpl,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  callNode: ts.Node
): boolean {
  const location = realLocation(callNode);
  if (!location) return false;
  let ok = true;
  forEachMethodFreeReference(fn, (id) => {
    if (!ok) return;
    let expected: ts.Symbol | undefined;
    try {
      expected =
        id.parent && ts.isShorthandPropertyAssignment(id.parent)
          ? ctx.typeChecker.getShorthandAssignmentValueSymbol(id.parent)
          : ctx.typeChecker.getSymbolAtLocation(id);
    } catch (error) {
      warnCheckerFailure(ctx, location, `specializing a call (resolving '${id.text}')`, error);
      ok = false;
      return;
    }
    const decls = expected?.declarations ?? [];
    if (!expected || decls.length === 0) return;
    // Declared inside the callee itself — travels with the body.
    if (
      decls.every(
        (d) => d.getSourceFile() === fn.getSourceFile() && d.pos >= fn.pos && d.end <= fn.end
      )
    ) {
      return;
    }
    const actual = resolveValueAt(ctx, id.text, location);
    if (
      actual === "error" ||
      !actual ||
      !sameSymbol(ctx.typeChecker, actual, expected, (e) =>
        warnCheckerFailure(ctx, location, `comparing '${id.text}' with its declaration`, e)
      )
    ) {
      ok = false;
    }
  });
  return ok;
}

/**
 * Is there a `// @no-specialize` on `node`'s line or on a comment line directly
 * above it? Only comment-only lines above count — a marker in a TRAILING
 * comment on the previous line belongs to that line's statement.
 */
function isMarkedNoSpecialize(node: ts.Node): boolean {
  try {
    const sourceText = node.getSourceFile().text;
    const nodeStart = node.getStart();
    const lineStart = sourceText.lastIndexOf("\n", nodeStart) + 1;
    const lineText = sourceText.slice(lineStart, nodeStart);
    const prevLineEnd = lineStart > 0 ? lineStart - 1 : 0;
    const prevLineStart = sourceText.lastIndexOf("\n", prevLineEnd - 1) + 1;
    const prevLineRaw = lineStart > 0 ? sourceText.slice(prevLineStart, prevLineEnd) : "";
    const prevLineTrimmed = prevLineRaw.trim();
    const prevLineText =
      prevLineTrimmed.startsWith("//") || prevLineTrimmed.startsWith("/*") ? prevLineRaw : "";
    // The whole word: `@no-specialize-warn` is another marker, which means nothing.
    return /@no-specialize(?![\w-])/.test(lineText + "\n" + prevLineText);
  } catch {
    // getSourceFile()/getStart() may fail on synthetic nodes: no marker
    return false;
  }
}

/**
 * Does `call` pass an instance, one of the arguments at `indices`, to a
 * parameter that takes one? `sortWith(xs, ordNumber)` does. `console.log(ordNumber)`
 * and `Object.hasOwn(ordNumber, key)` don't: there was nothing to specialize, so
 * TS9602 would only be noise.
 *
 * A parameter takes an instance when its declared type, or a part of a union, has
 * members and the instance has them, all but optional ones: the callee can call
 * those. `any`, `unknown`, `object` and an unconstrained `T` have none, and the
 * instance has none of the array's in `T | T[]`. It needn't be a typeclass's type,
 * as an instance needn't be either.
 */
function takesInstance(ctx: MacroContextImpl, call: ts.Node, indices: readonly number[]): boolean {
  if (isSyntheticNode(call) || !ts.isCallExpression(call)) return true;
  try {
    const checker = ctx.typeChecker;
    const signature = checker.getResolvedSignature(call);
    if (!signature) return true;
    // `xs.sortedBy(ordNumber)`, an extension's call as written, has no signature.
    if (!signature.declaration) return isMissingMember(checker, call.expression);
    const parameters = signature.getParameters();
    return indices.some((index) => {
      const argument = call.arguments[index];
      // `= implicit()` filled the parameter in.
      if (!argument) return true;
      const declaration = (parameters[index] ?? parameters.at(-1))?.valueDeclaration;
      if (!declaration || !ts.isParameter(declaration)) return false;
      const instance = checker.getTypeAtLocation(argument);
      const has = (m: ts.Symbol) =>
        (instance.flags & ts.TypeFlags.Any) !== 0 ||
        checker.getPropertyOfType(instance, m.name) !== undefined;
      const isInstance = (declared: ts.Type): boolean => {
        const type = checker.getBaseConstraintOfType(declared) ?? declared;
        if (type.isUnion()) return type.types.some(isInstance);
        const members = checker.getPropertiesOfType(type);
        return (
          members.some(has) &&
          members.every((m) => has(m) || (m.flags & ts.SymbolFlags.Optional) !== 0)
        );
      };
      const type = checker.getTypeAtLocation(declaration);
      // `...ords: Ord<A>[]` takes one each time.
      const each = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      return isInstance(declaration.dotDotDotToken && each ? each : type);
    });
  } catch (error) {
    warnCheckerFailure(ctx, call, "auto-specialization (the parameters of a call)", error);
    return true;
  }
}

/** Is `callee` `value.name`, where the type of `value` is known and has no `name`? */
function isMissingMember(checker: ts.TypeChecker, callee: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const receiver = checker.getTypeAtLocation(callee.expression);
  return (
    !(receiver.flags & ts.TypeFlags.Any) && !checker.getPropertyOfType(receiver, callee.name.text)
  );
}

/** Is `call` written `value.name(…)` for an extension `name`? Only words a reason, so a checker failure is a no. */
function isWrittenAsMethod(checker: ts.TypeChecker, call: ts.Node): boolean {
  try {
    return ts.isCallExpression(call) && isMissingMember(checker, call.expression);
  } catch {
    return false;
  }
}

export function tryAutoSpecialize(
  ctx: MacroContextImpl,
  verbose: boolean,
  specCache: SpecializationCache,
  node: ts.CallExpression
): ts.Expression | undefined {
  // A call rebuilt by the visitor (e.g. one `= implicit()` just completed via
  // factory.update*) keeps its text range but has no parent chain, so the
  // opt-out checks below read the ORIGINAL call it was built from.
  const markerNode = realLocation(node) ?? node;
  if (isInOptedOutScope(ctx.sourceFile, markerNode, globalResolutionScope, "macros")) {
    return undefined;
  }

  const nodeIsSynthetic = isSyntheticNode(node);
  if (!nodeIsSynthetic && isMarkedNoSpecialize(markerNode)) return undefined;

  const instanceArgs: {
    index: number;
    name: string;
    methods: DictMethodMap;
  }[] = [];
  const declarationOnlyArgs: { index: number; name: string }[] = [];

  for (let i = 0; i < node.arguments.length; i++) {
    const arg = node.arguments[i];
    // An instance after a spread isn't at the parameter its position gives,
    // and the spread may pass the caller's own.
    if (ts.isSpreadElement(arg)) break;
    const argName = getInstanceName(arg);
    if (!argName || (ts.isIdentifier(arg) && !mayBeInstance(arg))) continue;

    let methods = tryExtractInstanceFromSource(ctx, arg);

    // A resolvable argument whose source extraction failed: the
    // declaration-keyed registry (same declaration, never a same-named one).
    if (!methods && !isSyntheticNode(arg)) {
      let e: ts.Expression = arg;
      while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
      if (ts.isIdentifier(e)) {
        let sym: ts.Symbol | undefined;
        try {
          sym = ctx.typeChecker.getSymbolAtLocation(e);
        } catch (error) {
          warnCheckerFailure(ctx, e, `auto-specialization (symbol lookup of '${e.text}')`, error);
        }
        if (sym) methods = methodsForResolvedDeclaration(ctx, sym);
      }
    }

    // A synthetic argument (an `= implicit()` fill-in names the instance it
    // found). The fill-in is hygienic (buildInstanceReferenceAt): its bare
    // name is emitted only where it resolves to that instance, else it is a
    // protected alias whose target the binding cache records (an aliased
    // import or a module-level alias const). So: the alias's target, or the
    // name resolved in scope at the call, to a declaration, and extract from
    // that (never a table keyed by the name; tc#8 / core#4).
    // A propagated fill-in (the enclosing function's own implicit parameter)
    // records the parameter it names; it is read here, not resolved by name
    // (PEP-060 item 13, leftover c). A parameter is a run-time dictionary:
    // nothing to inline.
    if (!methods && isSyntheticNode(arg)) {
      let e: ts.Expression = arg;
      while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
      const target = implicitFillInTarget(e);
      const location = realLocation(node);
      if (target) {
        methods = methodsForResolvedDeclaration(ctx, target);
      } else if (ts.isIdentifier(e) && location) {
        methods = resolveDictForIdentifier(ctx, e, location, false);
      }
    }

    if (methods) {
      instanceArgs.push({ index: i, name: argName, methods });
    } else if (isDeclarationOnlyTypeclassInstance(ctx, arg, realLocation(node))) {
      declarationOnlyArgs.push({ index: i, name: argName });
    }
  }

  /** Is there nobody to tell why this call isn't specialized? */
  const isQuiet = () =>
    nodeIsSynthetic ||
    !takesInstance(
      ctx,
      markerNode,
      [...instanceArgs, ...declarationOnlyArgs].map((a) => a.index)
    );

  if (instanceArgs.length === 0) {
    // A typeclass instance imported from a package's compiled dist has no
    // readable method bodies, so it can never be inlined. Say so instead of
    // silently keeping dictionary passing (validate `nativeSchema`, fp
    // `optionFunctor`).
    if (declarationOnlyArgs.length > 0 && !isQuiet() && !makesInstance(ctx, node)) {
      const fn = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "<anonymous>";
      skippedSpecialization(
        ctx,
        markerNode,
        fn,
        `instance ${declarationOnlyArgs.map((a) => `'${a.name}'`).join(", ")} is only visible as a ` +
          `declaration (from a .d.ts), so its method bodies cannot be inlined; ` +
          `falling back to dictionary passing.`
      );
    }
    return undefined;
  }

  const fnName = ts.isIdentifier(node.expression)
    ? node.expression.text
    : ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name.text
      : "<anonymous>";

  const fnBody = resolveAutoSpecFunctionBody(ctx.typeChecker, node.expression, (e) =>
    warnCheckerFailure(ctx, node, `specializing the call to '${fnName}' (resolving its body)`, e)
  );
  if (!fnBody) {
    const imported = isImportedCallee(ctx.typeChecker, node.expression);
    if (!isQuiet() && !(imported && makesInstance(ctx, node))) {
      skippedSpecialization(
        ctx,
        node,
        fnName,
        imported
          ? `the function is imported, and only a function declared in the same file is ` +
              `specialized (its body could reference that module's private helpers). ` +
              `The call keeps dictionary passing, which is correct.`
          : isWrittenAsMethod(ctx.typeChecker, markerNode)
            ? `a call written as a method isn't specialized. For a hot path, declare the ` +
              `function in this file and call it: ${fnName}(…).`
            : `function body not resolvable. ` +
              `Declare it as a const arrow function or named function so its body can be resolved.`
      );
    }
    return undefined;
  }

  // The specialization is a hoisted arrow placed at the call site's block:
  // a body that depends on its own receiver/activation, or whose free names
  // resolve differently there (a caller-local `n` shadowing the callee's
  // module-level `n`), would change meaning (core#9). So would inlining an
  // instance method whose free names don't resolve the same at the call site.
  if (
    fnBody.asteriskToken ||
    calleeUsesReceiver(fnBody) ||
    !calleeFreeNamesResolveSameAt(ctx, fnBody, node) ||
    !instanceArgs.every((a) =>
      Array.from(a.methods.methods.values()).every((m) =>
        methodFreeNamesResolveSameAt(ctx, m, realLocation(node))
      )
    )
  ) {
    return undefined;
  }

  const notCopied = whyNotCopied(ctx, fnBody);
  if (notCopied) {
    if (!isQuiet()) {
      const instead = "falling back to dictionary passing.";
      skippedSpecialization(ctx, node, fnName, `${notCopied}; ${instead}`);
    }
    return undefined;
  }

  const body = ts.isFunctionDeclaration(fnBody) ? fnBody.body : fnBody.body;
  if (body && ts.isBlock(body)) {
    const classification = classifyInlineFailureDetailed(body);
    if (classification.reason && !classification.canFlatten) {
      // Nothing for void functions - "no return statement" is expected for them
      const isVoidFunction = isVoidReturnType(ctx.typeChecker, fnBody);
      if (!(classification.reason === "no return statement" && isVoidFunction) && !isQuiet()) {
        const help = getInlineFailureHelp(classification.reason);
        skippedSpecialization(ctx, node, fnName, `${classification.reason}. ${help}`);
      }
      return undefined;
    }
  }

  if (verbose) {
    console.log(
      `[typesugar] Auto-specializing call to ${fnName} with instance: ${instanceArgs.map((a) => a.name).join(", ")}`
    );
  }

  const fnSymbolId = calleeCacheId(ctx, node);
  const dictBrands = instanceArgs.map((a) => a.methods.brand);
  // The hoisted copy has no type parameters: its annotations get this call's
  // types (`a: A` → `a: Feature`), so the expanded TypeScript type-checks.
  const instantiated = instantiatedAnnotations(
    ctx,
    fnBody,
    realLocation(node),
    new Set(instanceArgs.map((a) => a.index))
  );
  const typeParamNames = new Set(fnBody.typeParameters?.map((tp) => tp.name.text));
  const untyped = fnBody.parameters.find(
    (p, i) =>
      !instanceArgs.some((a) => a.index === i) &&
      !instantiated?.params.has(i) &&
      (p.type ? typeNodeRefsAny(p.type, typeParamNames) : !p.initializer)
  );
  // A label macro's block (`seq: { … }`) is checked again after expansion, where
  // `noImplicitAny` reports the parameter whose annotation the copy drops.
  if (untyped && ts.findAncestor(realLocation(node), ts.isLabeledStatement)) {
    if (!isQuiet()) {
      const name = ts.isIdentifier(untyped.name) ? untyped.name.text : "{ … }";
      const reason = `the copy would have no type for its parameter '${name}' in this block`;
      skippedSpecialization(ctx, node, fnName, `${reason}; falling back to dictionary passing.`);
    }
    return undefined;
  }
  // Key by WHICH instance sits at WHICH position — two different Show<Point>
  // instances (or the same two swapped) must not share a body (tc#9) — and by
  // the types the copy is annotated with (`tag(x, 1)` and `tag(x, "s")`).
  const dictIdentities = instanceArgs.map(
    (a) => `${a.index}:${instanceIdentity(ctx, node.arguments[a.index], a.name)}`
  );
  if (instantiated) dictIdentities.push(...instantiated.key.map((k) => `type ${k}`));
  const cacheKey =
    fnSymbolId === undefined
      ? undefined
      : SpecializationCache.computeKey(fnSymbolId, dictIdentities);

  const cachedEntry = cacheKey === undefined ? undefined : specCache.get(cacheKey);
  if (cachedEntry) {
    if (verbose) {
      console.log(`[typesugar] Reusing cached specialization: ${cachedEntry.ident.text}`);
    }
    const dictParamIndices = new Set(instanceArgs.map((a) => a.index));
    const remainingArgs = Array.from(node.arguments).filter((_, i) => !dictParamIndices.has(i));
    recordInlinedCallSite(node);
    return ctx.factory.createCallExpression(cachedEntry.ident, undefined, remainingArgs);
  }

  try {
    const specialized = inlineAutoSpecializeForHoisting(
      ctx,
      fnBody,
      instanceArgs,
      fnName,
      instantiated,
      realLocation(node)
    );

    if (specialized) {
      const hoistedIdent = SpecializationCache.generateHoistedName(fnName, dictBrands, ctx.hygiene);
      const hoistedDecl = createHoistedSpecialization(ctx.factory, hoistedIdent, specialized);
      // The copy is the call's output: an error in it is placed at the call,
      // not on the original declaration its tokens map to (origin-tags.ts).
      const callSite = realLocation(node);
      if (callSite) tagMacroOutput(hoistedDecl, callSite, fnName);

      if (cacheKey === undefined) specCache.hoistUncached(hoistedIdent, hoistedDecl);
      else specCache.set(cacheKey, hoistedIdent, hoistedDecl);

      if (verbose) {
        console.log(`[typesugar] Created hoisted specialization: ${hoistedIdent.text}`);
      }

      const dictParamIndices = new Set(instanceArgs.map((a) => a.index));
      const remainingArgs = Array.from(node.arguments).filter((_, i) => !dictParamIndices.has(i));
      recordInlinedCallSite(node);
      // Type arguments are dropped: the hoisted arrow has no type parameters.
      return ctx.factory.createCallExpression(hoistedIdent, undefined, remainingArgs);
    } else {
      if (!isQuiet()) {
        skippedSpecialization(
          ctx,
          node,
          fnName,
          `inlining returned no result; falling back to dictionary passing.`
        );
      }
    }
  } catch (error) {
    if (!isQuiet()) {
      skippedSpecialization(ctx, node, fnName, `${error}. Falling back to dictionary passing.`);
    }
    if (verbose) {
      console.log(`[typesugar] Auto-specialization failed: ${error}`);
    }
  }

  return undefined;
}

/**
 * The specialization cache's key for the callee of `node`: its symbol's
 * identity. Undefined when the checker has no symbol for it (or fails): then
 * the call's specialization is not shared with any other call's. It used to
 * fall back to the callee's NAME, so two different functions of that name
 * called with the same instances could share one hoisted body. Not a
 * degrading fallback (an unshared copy is correct), so nothing is warned.
 */
function calleeCacheId(ctx: MacroContextImpl, node: ts.CallExpression): string | undefined {
  try {
    const fnSymbol = ctx.typeChecker.getSymbolAtLocation(node.expression);
    return fnSymbol ? `fn#${stableSymbolId(fnSymbol)}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The source call sites (parse-tree nodes) whose call this pass replaced by
 * an inlined instance method body or a specialized copy, and their files.
 * The declaration emit reads it for the same file in the same pass
 * (declaration-annotations.ts): an exported declaration whose initializer
 * contains one is annotated with the type the source gives it, since the
 * inlined body can be typed more precisely than the call (`unknown` →
 * `number[]`). A live keyed registry written as each call is inlined
 * (CLAUDE.md "Resolving things a macro just generated"), not a scan of the
 * source for calls that look inlinable. An entry left from an earlier pass
 * (a SourceFile a later program reuses) only adds an annotation with the
 * source's own type, which is never wrong.
 */
const inlinedCallSites = new WeakSet<ts.Node>();
const filesWithInlinedCalls = new WeakSet<ts.SourceFile>();

function recordInlinedCallSite(node: ts.Node): void {
  const site = ts.getParseTreeNode(realLocation(node) ?? node);
  if (!site || isSyntheticNode(site)) return;
  inlinedCallSites.add(site);
  filesWithInlinedCalls.add(site.getSourceFile());
}

/** Was the source node `node`'s call inlined (or specialized) in a pass over its file? */
export function isInlinedCallSite(node: ts.Node): boolean {
  return inlinedCallSites.has(node);
}

/** Did a pass over `file` (a parse-tree file) inline or specialize any call in it? */
export function hasInlinedCallSites(file: ts.SourceFile): boolean {
  return filesWithInlinedCalls.has(file);
}

/** Report TS9602 (from the diagnostic catalog): `fn`'s call keeps dictionary passing, because `reason`. */
function skippedSpecialization(
  ctx: MacroContextImpl,
  node: ts.Node,
  fn: string,
  reason: string
): void {
  ctx.diagnostic(TS9602).at(node).withArgs({ fn, reason }).emit();
}

// ---------------------------------------------------------------------------
// Return-type-driven specialization helpers
// ---------------------------------------------------------------------------

const resolvedDeclarationRefs = new WeakMap<
  ts.TypeChecker,
  WeakMap<ts.SourceFile, Map<string, ts.Symbol | null>>
>();

/**
 * The symbol a registered `DeclarationRef` names, alias imports followed, or
 * undefined when it doesn't resolve from this file (its module isn't in the
 * program). Cached per checker and file: a `{ module }` ref resolves through
 * the file's own imports first, and a watch rebuild can reuse an unchanged
 * SourceFile in a new program, whose symbols are new.
 */
function resolveDeclarationRef(ctx: MacroContextImpl, ref: DeclarationRef): ts.Symbol | undefined {
  let byFile = resolvedDeclarationRefs.get(ctx.typeChecker);
  if (!byFile) resolvedDeclarationRefs.set(ctx.typeChecker, (byFile = new WeakMap()));
  let cache = byFile.get(ctx.sourceFile);
  if (!cache) byFile.set(ctx.sourceFile, (cache = new Map()));
  const key = "global" in ref ? `global:${ref.global}` : `${ref.module}#${ref.name}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached ?? undefined;

  const checker = ctx.typeChecker;
  const unalias = (sym: ts.Symbol | undefined): ts.Symbol | undefined =>
    sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
  let sym: ts.Symbol | undefined;
  try {
    if ("global" in ref) {
      // Resolved with no location, so only a global can answer: a module's
      // own declaration of the same name is a different symbol.
      sym = checker.resolveName(
        ref.global,
        undefined,
        ts.SymbolFlags.Type | ts.SymbolFlags.Value,
        false
      );
    } else {
      // "Result.ok": the export, then each member of the class or namespace
      // (a class's statics are its symbol's exports) or of the value's type.
      const [first, ...members] = ref.name.split(".");
      sym = unalias(moduleExport(ctx, ref.module, first));
      for (const member of members) {
        if (!sym) break;
        sym = unalias(
          sym.exports?.get(ts.escapeLeadingUnderscores(member)) ??
            checker.getPropertyOfType(checker.getTypeOfSymbol(sym), member)
        );
      }
    }
  } catch (error) {
    const name = key.replace("#", "'s ");
    warnCheckerFailure(
      ctx,
      undefined,
      `return-type-driven specialization (resolving ${name})`,
      error
    );
    sym = undefined;
  }
  cache.set(key, sym ?? null);
  return sym;
}

/**
 * The declarations a type is an instance of, to compare by identity with
 * registered `DeclarationRef`s: its type alias (`Either<E, A>`, a union) and
 * every alias that alias is declared as (`type Res<A> = Either<string, A>`
 * keeps `Res` as the type's alias symbol, so `Either` is found only through
 * `Res`'s declaration), its interface or class, and the same for each
 * non-nullish member of a union (`Option<A> | undefined`). Never its name
 * (PEP-062).
 */
function typeDeclarationSymbols(ctx: MacroContextImpl, type: ts.Type): ts.Symbol[] {
  const symbols: ts.Symbol[] = [];
  const addAliasChain = (alias: ts.Symbol): void => {
    let current: ts.Symbol | undefined = alias;
    while (current && !symbols.includes(current)) {
      symbols.push(current);
      const decl = current.declarations?.find(ts.isTypeAliasDeclaration);
      if (!decl || !ts.isTypeReferenceNode(decl.type) || isSyntheticNode(decl.type)) return;
      const typeName = decl.type.typeName;
      try {
        let next = ctx.typeChecker.getSymbolAtLocation(
          ts.isQualifiedName(typeName) ? typeName.right : typeName
        );
        if (next && next.flags & ts.SymbolFlags.Alias) {
          next = ctx.typeChecker.getAliasedSymbol(next);
        }
        current = next;
      } catch (error) {
        warnCheckerFailure(
          ctx,
          decl,
          "return-type-driven specialization (resolving a type alias)",
          error
        );
        return;
      }
    }
  };
  const add = (t: ts.Type): void => {
    if (t.aliasSymbol) addAliasChain(t.aliasSymbol);
    const sym = t.getSymbol();
    if (sym) symbols.push(sym);
  };
  add(type);
  if (type.isUnion()) {
    for (const t of type.types) {
      if (!(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) add(t);
    }
  }
  return symbols;
}

/** Whether `ref` resolves to one of `symbols`. */
function refIsAmong(ctx: MacroContextImpl, ref: DeclarationRef, symbols: ts.Symbol[]): boolean {
  const sym = resolveDeclarationRef(ctx, ref);
  return sym !== undefined && symbols.includes(sym);
}

/**
 * The type a call's result is expected to have: its contextual type, else
 * its variable's annotation or its function's return annotation. `onFailure`
 * is told when the checker fails on one of those (a failure on the contextual
 * type falls through to the annotations; one on an annotation gives none).
 */
export function getContextualTypeForCall(
  typeChecker: ts.TypeChecker,
  node: ts.CallExpression,
  onFailure?: (error: unknown) => void
): ts.Type | undefined {
  try {
    const contextual = typeChecker.getContextualType(node);
    if (contextual) return contextual;
  } catch (error) {
    onFailure?.(error);
  }

  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.type) {
    try {
      return typeChecker.getTypeFromTypeNode(parent.type);
    } catch (error) {
      onFailure?.(error);
      return undefined;
    }
  }

  if (ts.isReturnStatement(parent)) {
    let current: ts.Node | undefined = parent.parent;
    while (current) {
      if (
        (ts.isFunctionDeclaration(current) ||
          ts.isArrowFunction(current) ||
          ts.isFunctionExpression(current) ||
          ts.isMethodDeclaration(current)) &&
        current.type
      ) {
        try {
          return typeChecker.getTypeFromTypeNode(current.type);
        } catch (error) {
          onFailure?.(error);
          return undefined;
        }
      }
      current = current.parent;
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Result algebra specialization
// ---------------------------------------------------------------------------

export function specializeForResultAlgebra(
  ctx: MacroContextImpl,
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  algebra: ResultAlgebra,
  source: ResultSource,
  target?: ts.Type
): ts.Expression | undefined {
  const params = Array.from(fn.parameters);
  const body = ts.isFunctionDeclaration(fn) ? fn.body : fn.body;
  if (!body) return undefined;

  const rewrittenBody = rewriteResultCalls(ctx, body, algebra, source, target);
  if (!rewrittenBody) return undefined;

  let finalBody: ts.ConciseBody = rewrittenBody as ts.ConciseBody;

  if (ts.isBlock(rewrittenBody)) {
    const analysis = analyzeForFlattening(rewrittenBody);
    if (analysis.canFlatten) {
      const flattened = flattenReturnsToExpression(ctx, rewrittenBody);
      if (flattened) {
        finalBody = flattened;
      }
    }
  }

  return ctx.factory.createArrowFunction(
    undefined,
    undefined,
    params,
    undefined,
    ctx.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    finalBody
  );
}

/**
 * Rewrite the calls in `node` that construct a `source` Result through
 * `algebra`. A call is a constructor when its callee resolves, alias imports
 * followed, to one of `source`'s registered `ok`/`err` declarations; a
 * function that merely shares the name (`ok`, `Result.err`) is left alone.
 * Undefined, with a warning, when a callee can't be checked: a partly
 * rewritten body would mix the two representations.
 *
 * For an `@opaque` `target` (`Option`), what the algebra makes of a call is
 * the value `Some(v)` or `None` erases to, so it is written as that in the
 * checked text.
 */
export function rewriteResultCalls(
  ctx: MacroContextImpl,
  node: ts.Node,
  algebra: ResultAlgebra,
  source: ResultSource,
  target?: ts.Type
): ts.Node | undefined {
  const resolveAll = (refs: readonly DeclarationRef[]): Set<ts.Symbol> =>
    new Set(refs.flatMap((ref) => resolveDeclarationRef(ctx, ref) ?? []));
  const okConstructors = resolveAll(source.ok);
  const errConstructors = resolveAll(source.err);
  let failed = false;
  const kept = target && keptConstructorsOf(ctx, target);

  function constructorKind(call: ts.CallExpression): "ok" | "err" | undefined {
    const callee = call.expression;
    const name = ts.isIdentifier(callee)
      ? callee
      : ts.isPropertyAccessExpression(callee)
        ? callee.name
        : undefined;
    if (!name) return undefined;
    if (isSyntheticNode(name)) {
      failed = true;
      ctx.reportWarning(
        call,
        `typesugar skipped return-type-driven specialization to ${algebra.name}: a macro-generated call in the body can't be checked against ${source.name}'s constructors.`
      );
      return undefined;
    }
    try {
      let sym = ctx.typeChecker.getSymbolAtLocation(name);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = ctx.typeChecker.getAliasedSymbol(sym);
      if (!sym) return undefined;
      if (okConstructors.has(sym)) return "ok";
      if (errConstructors.has(sym)) return "err";
      return undefined;
    } catch (error) {
      failed = true;
      warnCheckerFailure(
        ctx,
        call,
        `return-type-driven specialization to ${algebra.name} (checking a call in the body)`,
        error
      );
      return undefined;
    }
  }

  function visit(n: ts.Node): ts.Node {
    if (failed) return n;
    if (ts.isCallExpression(n)) {
      const kind = constructorKind(n);
      if (kind) {
        const arg =
          n.arguments.length >= 1
            ? (ts.visitNode(n.arguments[0], visit) as ts.Expression)
            : ctx.factory.createIdentifier("undefined");
        const out = kind === "ok" ? algebra.rewriteOk(ctx, arg) : algebra.rewriteErr(ctx, arg);
        if (!kept) return out;
        return kind === "ok" && out === arg && kept.identity
          ? kept.identity(out)
          : kept.constant(out);
      }
    }

    return ts.visitEachChild(n, visit, ctx.transformContext);
  }

  const rewritten = ts.visitNode(node, visit) as ts.Node;
  return failed ? undefined : rewritten;
}

// ---------------------------------------------------------------------------
// Return-type-driven specialization entry point
// ---------------------------------------------------------------------------

export function tryReturnTypeDrivenSpecialize(
  ctx: MacroContextImpl,
  verbose: boolean,
  specCache: SpecializationCache,
  node: ts.CallExpression
): ts.Expression | undefined {
  // Only registered Result sources and algebras take part, each matched by
  // its declaration (PEP-062): with none registered, there is nothing to do.
  const sources = getResultSources();
  const algebras = getResultAlgebras();
  if (sources.length === 0 || algebras.length === 0) return undefined;
  if (isSyntheticNode(node)) return undefined;

  let fnType: ts.Type;
  try {
    fnType = ctx.typeChecker.getTypeAtLocation(node.expression);
  } catch (error) {
    warnCheckerFailure(ctx, node, "return-type-driven specialization of this call", error);
    return undefined;
  }
  const callSigs = fnType.getCallSignatures();
  if (!callSigs.length) return undefined;

  const returnType = callSigs[0].getReturnType();

  // A third-party Result (neverthrow's, or any type merely named `Result`)
  // is never a source: the return type must BE a registered source's type.
  const returnSymbols = typeDeclarationSymbols(ctx, returnType);
  const source = sources.find((s) => refIsAmong(ctx, s.type, returnSymbols));
  if (!source) {
    return undefined;
  }

  const contextualType = getContextualTypeForCall(ctx.typeChecker, node, (e) =>
    warnCheckerFailure(ctx, node, "return-type-driven specialization of this call", e)
  );
  if (!contextualType) {
    return undefined;
  }

  const targetSymbols = typeDeclarationSymbols(ctx, contextualType);
  if (refIsAmong(ctx, source.type, targetSymbols)) {
    return undefined;
  }

  const algebra = algebras.find((a) =>
    a.targetTypes.some((ref) => refIsAmong(ctx, ref, targetSymbols))
  );
  if (!algebra) {
    return undefined;
  }

  const fnName = ts.isIdentifier(node.expression)
    ? node.expression.text
    : ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name.text
      : "<anonymous>";

  if (verbose) {
    console.log(
      `[typesugar] Return-type-driven specialization: ${fnName} from ${source.name} to ${algebra.name}`
    );
  }

  const fnBody = resolveAutoSpecFunctionBody(ctx.typeChecker, node.expression, (e) =>
    warnCheckerFailure(ctx, node, `specializing the call to '${fnName}' (resolving its body)`, e)
  );
  if (!fnBody) {
    return undefined;
  }

  const notCopied = whyNotCopied(ctx, fnBody);
  if (notCopied) {
    if (!isMarkedNoSpecialize(realLocation(node) ?? node)) {
      const instead = `the call keeps returning a ${source.name}.`;
      skippedSpecialization(ctx, node, fnName, `${notCopied}; ${instead}`);
    }
    return undefined;
  }

  const fnSymbolId = calleeCacheId(ctx, node);
  const cacheKey =
    fnSymbolId === undefined
      ? undefined
      : SpecializationCache.computeKey(fnSymbolId, [resultAlgebraKey(algebra)]);

  const cachedEntry = cacheKey === undefined ? undefined : specCache.get(cacheKey);
  if (cachedEntry) {
    if (verbose) {
      console.log(
        `[typesugar] Reusing cached result-type specialization: ${cachedEntry.ident.text}`
      );
    }
    return ctx.factory.createCallExpression(
      cachedEntry.ident,
      node.typeArguments,
      Array.from(node.arguments)
    );
  }

  const specialized = specializeForResultAlgebra(ctx, fnBody, algebra, source, contextualType);
  if (!specialized) {
    return undefined;
  }

  const hoistedIdent = SpecializationCache.generateHoistedName(fnName, [algebra.name], ctx.hygiene);
  const hoistedDecl = createHoistedSpecialization(ctx.factory, hoistedIdent, specialized);
  const callSite = realLocation(node);
  if (callSite) tagMacroOutput(hoistedDecl, callSite, fnName);

  if (cacheKey === undefined) specCache.hoistUncached(hoistedIdent, hoistedDecl);
  else specCache.set(cacheKey, hoistedIdent, hoistedDecl);

  if (verbose) {
    console.log(`[typesugar] Created hoisted result-type specialization: ${hoistedIdent.text}`);
  }

  return ctx.factory.createCallExpression(
    hoistedIdent,
    node.typeArguments,
    Array.from(node.arguments)
  );
}

// ---------------------------------------------------------------------------
// Derived instance call inlining (Wave 4 — PEP-019)
// ---------------------------------------------------------------------------

/**
 * How far the instance calls in one inlined body are followed: this many
 * bodies inside each other, and this many calls in all. {@link callsItself}
 * ends what has no end; these are for bodies that call others so often that
 * the output explodes (each of 20 methods calling the next one twice).
 */
const MAX_RECURSIVE_INLINE_DEPTH = 50;
const MAX_NESTED_INLINED_CALLS = 500;

/**
 * Try to inline a direct method call on a known typeclass instance.
 *
 * Handles patterns like:
 *   eqPoint.eq(p1, p2)  → p1.x === p2.x && p1.y === p2.y
 *   showUser.show(u)     → `User(name = ${u.name}, age = ${u.age})`
 *
 * After initial inlining, recursively resolves nested instance calls
 * (e.g., eqNumber.eq(a.x, b.x) → a.x === b.x).
 *
 * `scopeNode` is the source node the call stands for when `node` itself is
 * synthetic (e.g. the binary expression an operator rewrite replaced); names
 * in the inlined body are resolved there.
 *
 * Declines (returns undefined, keeping the ordinary call) unless the receiver
 * resolves to that instance's own declaration, the method body's free names
 * mean the same thing at the call site, and `inlineMethod`'s semantic checks
 * pass.
 */
export function tryInlineDerivedInstanceCall(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  scopeNode?: ts.Node,
  temps?: StatementTemps
): ts.Expression | undefined {
  if (!ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (!ts.isIdentifier(node.expression.expression)) return undefined;

  const location = realLocation(node, scopeNode);
  const methodName = node.expression.name.text;

  const methodMap = resolveDictForIdentifier(ctx, node.expression.expression, location, true);
  if (!methodMap) return undefined;

  const method = methodMap.methods.get(methodName);
  if (!method) return undefined;
  const mismatch = methodFreeNameMismatch(ctx, method, location);
  if (mismatch) {
    if (mismatch.notInScope && mismatch.name && location) {
      reportFreeNameNotInScope(
        ctx,
        location,
        `${node.expression.expression.text}.${methodName}`,
        mismatch.name
      );
    }
    return undefined;
  }

  // A value the inlined body reads more than once (a rational's `a.d * b.d`
  // in `p + q + r`) is bound to a `const` before the statement when the call
  // is evaluated first and once in it (evaluatedFirstOnceIn), and committed
  // only if the call is inlined. An operand with an effect (`mk() + mk()`)
  // may be hoisted only when nothing in the statement is evaluated before the
  // call at all (nothingEvaluatedBeforeIn): in `pv + (bump() + bump())` the
  // statement reads `pv` first, and hoisting the bumps in front of the
  // statement would read it after them (review 7).
  const pending: ts.Statement[] = [];
  const first = !!temps && !!scopeNode && evaluatedFirstOnceIn(temps.anchor, scopeNode);
  const hoistEffects =
    first &&
    nothingEvaluatedBeforeIn(temps!.anchor, scopeNode!, ctx.typeChecker, (n, error) =>
      warnCheckerFailure(ctx, n, "hoisting an inlined call's effects (left in place)", error)
    );
  const hoistConst = first
    ? (name: ts.Identifier, init: ts.Expression): void => {
        pending.push(
          ctx.factory.createVariableStatement(
            undefined,
            ctx.factory.createVariableDeclarationList(
              [ctx.factory.createVariableDeclaration(name, undefined, undefined, init)],
              ts.NodeFlags.Const
            )
          )
        );
      }
    : undefined;
  if (narrowedArgumentsBlockInlining(ctx, node, method)) return undefined;
  const inlined = inlineMethod(ctx, method, Array.from(node.arguments), {
    hoistConst,
    hoistEffects,
    methodsOf: instanceMethodsOf(ctx),
  });
  if (!inlined) return undefined;
  // A method type parameter the call doesn't instantiate, written `unknown`,
  // would type the inlined body differently from the call (`(fa as
  // unknown[]).map((x: number) => …)` is an error): the call goes through
  // the instance.
  const typed = reexpressInlinedTypes(ctx, inlined, method, location, node);
  const reexpressed = typed && !typed.approximated ? typed.expr : undefined;
  if (!reexpressed) return undefined;
  temps?.declarations.push(...pending);

  const result = recursivelyInlineInstanceCalls(ctx, reexpressed, 0, location);
  recordInlinedCallSite(location ?? node);

  // Strip comments from the inlined output — the method template can carry
  // trivia from the instance declaration (e.g. JSDoc), which the printer
  // would otherwise emit at the call site. (Behavior unified from the legacy
  // transformer in PEP-053 Wave 3.)
  return preserveSourceMap(cloneWithoutComments(result), node);
}

/**
 * Declarations to place just before one statement of a statement list
 * (source file, block, module block) while it is visited: the transformer
 * opens one per statement (MacroTransformer.visitStatementContainer) and
 * splices what was added before the visited statement.
 */
export interface StatementTemps {
  readonly anchor: ts.Statement;
  readonly declarations: ts.Statement[];
}

/**
 * Is `node` (real source, with parents) evaluated unconditionally, exactly
 * once, and before anything else with an effect, each time `anchor` runs? Then
 * an effect-free value it computes can be bound to a `const` declared just
 * before `anchor` instead. Walks up through parentheses and the operands of
 * non-short-circuit, non-assignment binary operators (a right operand only
 * when its left one has no effect: `a + b + c`, `a + (b + c)`), to the
 * expression of an expression or `return` statement, or the initializer of
 * the FIRST declaration of a variable statement (a later one would run after
 * the earlier declarators, which may have effects or declare a name it reads).
 * Anything else (a function boundary, `?:`, `&&`, a call argument) is no.
 */
export function evaluatedFirstOnceIn(anchor: ts.Statement, node: ts.Node): boolean {
  if (isSyntheticNode(node)) return false;
  let child: ts.Node = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isParenthesizedExpression(parent)) continue;
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken ||
        op === ts.SyntaxKind.CommaToken ||
        (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
      ) {
        return false;
      }
      if (child === parent.right && !isEffectFreeSyntax(parent.left)) return false;
      continue;
    }
    if (ts.isExpressionStatement(parent) || ts.isReturnStatement(parent)) {
      return parent === anchor && parent.expression === child;
    }
    if (ts.isVariableDeclaration(parent)) {
      const list = parent.parent;
      return (
        parent.initializer === child &&
        ts.isVariableDeclarationList(list) &&
        list.declarations[0] === parent &&
        list.parent === anchor
      );
    }
    return false;
  }
  return false;
}

/**
 * Given {@link evaluatedFirstOnceIn}, is NOTHING evaluated before `node` each
 * time `anchor` runs, except values no effect can change? The left operands
 * passed on the way up are effect-free; this asks more: that each is
 * constant -- literals, `this`, and names bound by `const` (checker:
 * the symbol's declaration is a `const` variable declaration). A read of a `let`, a parameter, an import (a live binding) or a
 * property (`pv`, `this.pos`, `a.x`) is evaluated before `node`, so an effect
 * `node` has must not be moved in front of the statement: it could change
 * what that read sees. Unresolvable or synthetic names are not constant.
 */
export function nothingEvaluatedBeforeIn(
  anchor: ts.Statement,
  node: ts.Node,
  checker: ts.TypeChecker,
  /**
   * Told when the checker fails on a name and it is taken as not constant
   * (the conservative answer: nothing is moved before the statement); the
   * caller makes that visible (CLAUDE.md).
   */
  onCheckerFailure?: (node: ts.Node, error: unknown) => void
): boolean {
  if (!evaluatedFirstOnceIn(anchor, node)) return false;
  let child: ts.Node = node;
  for (
    let parent = node.parent;
    parent && parent !== anchor;
    child = parent, parent = parent.parent
  ) {
    if (ts.isBinaryExpression(parent) && child === parent.right) {
      if (!isConstantSyntax(parent.left, checker, onCheckerFailure)) return false;
    }
  }
  return true;
}

function isConstantSyntax(
  e: ts.Expression,
  checker: ts.TypeChecker,
  onCheckerFailure?: (node: ts.Node, error: unknown) => void
): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    ts.isNumericLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(e)) {
    // Identity through the checker, not the name (CLAUDE.md); a synthetic
    // node is outside the checker's contract, so it is simply not constant.
    if (isSyntheticNode(e)) return false;
    let symbol: ts.Symbol | undefined;
    try {
      symbol = checker.getSymbolAtLocation(e);
    } catch (error) {
      onCheckerFailure?.(e, error);
      return false;
    }
    const decl = symbol?.valueDeclaration;
    return (
      !!decl &&
      ts.isVariableDeclaration(decl) &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0
    );
  }
  return false;
}

/**
 * Literals, names and property reads. Not an operator on them: that can be a
 * call of an instance's method.
 */
function isEffectFreeSyntax(e: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    ts.isIdentifier(e) ||
    ts.isNumericLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isPropertyAccessExpression(e)) {
    return !e.questionDotToken && isEffectFreeSyntax(e.expression);
  }
  return false;
}

/**
 * Recursively inline nested instance method calls within an expression.
 *
 * After the top-level inline (e.g., eqPoint.eq → body with eqNumber.eq calls),
 * this walks the result and inlines any remaining known instance calls. The
 * nested receivers are synthetic copies; they are resolved by name at the
 * original call site (`location`), which `methodFreeNamesResolveSameAt` has
 * already verified binds them to the same declarations the method body saw.
 * Names the expression itself binds (`bound`: a local of an inlined body, a
 * parameter of one applied as an IIFE) don't mean there what they mean at
 * `location`, so a call through one, or of a body that reads one, is left.
 *
 * A call to a method that can reach itself (a list's `Show` showing its tail)
 * stays a call: see {@link callsItself}.
 */
function recursivelyInlineInstanceCalls(
  ctx: MacroContextImpl,
  node: ts.Expression,
  depth: number,
  location: ts.Node | undefined,
  outerBound: ReadonlySet<string> = new Set(),
  budget: { calls: number } = { calls: MAX_NESTED_INLINED_CALLS }
): ts.Expression {
  if (depth >= MAX_RECURSIVE_INLINE_DEPTH) return node;
  const bound = new Set(outerBound);
  collectBoundNames(node, bound);

  /** The known instance `id` names, if `bound` doesn't hide it. */
  const instanceNamed: InstanceOf = (id) =>
    bound.has(id.text) ? undefined : resolveDictForIdentifier(ctx, id, location, true)?.methods;

  function visit(n: ts.Node): ts.Node {
    const method =
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      budget.calls > 0
        ? instanceNamed(n.expression.expression)?.get(n.expression.name.text)
        : undefined;
    if (
      method &&
      ![...bound].some((name) => method.freeSymbols?.has(name) || callsByOwnName(method, name)) &&
      !callsItself(ctx, method, n as ts.CallExpression, instanceNamed) &&
      methodFreeNamesResolveSameAt(ctx, method, location)
    ) {
      const call = n as ts.CallExpression;
      const inlined = inlineMethod(ctx, method, Array.from(call.arguments), {
        methodsOf: instanceMethodsOf(ctx),
      });
      const typed = inlined && reexpressInlinedTypes(ctx, inlined, method, location, call);
      const reexpressed = typed && !typed.approximated ? typed.expr : undefined;
      if (reexpressed) {
        budget.calls--;
        return recursivelyInlineInstanceCalls(ctx, reexpressed, depth + 1, location, bound, budget);
      }
    }

    return ts.visitEachChild(n, visit, ctx.transformContext);
  }

  return ts.visitNode(node, visit) as ts.Expression;
}

/** The name a method that is a named function calls itself by. */
function ownNameOf({ node }: DictMethod): string | undefined {
  return node && (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node))
    ? node.name?.text
    : undefined;
}

/** Is `name` the method's own function name, and does its body read it? */
function callsByOwnName(method: DictMethod, name: string): boolean {
  return (
    name === ownNameOf(method) &&
    method.node !== undefined &&
    collectMethodFreeNames(method.node).has(name)
  );
}

/** Add every name a variable, parameter, function, class or enum within `node` declares. */
function collectBoundNames(node: ts.Node, into: Set<string>): void {
  const visit = (n: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(n) ||
        ts.isParameter(n) ||
        ts.isBindingElement(n) ||
        ts.isFunctionDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassLike(n) ||
        ts.isEnumDeclaration(n)) &&
      n.name &&
      ts.isIdentifier(n.name)
    ) {
      into.add(n.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
}

/** The methods of the known instance that a name stands for. */
type InstanceOf = (id: ts.Identifier) => DictMethodMap["methods"] | undefined;

/**
 * Can `call`, one of `method`, reach `method` again through the instance
 * methods it refers to, or those the arguments carry into it
 * (`S.run(S, x)` with `run: (self, x) => … self.run(self, x.next)`)?
 * Inlining one inside another body has no end, and when several instances call
 * each other (the types of a syntax tree) it multiplies at every step. Methods
 * are compared by declaration: extracting an instance twice gives two objects.
 * One without a declaration is a primitive's, which refers to no instance.
 */
function callsItself(
  ctx: MacroContextImpl,
  method: DictMethod,
  call: ts.CallExpression,
  instanceNamed: InstanceOf
): boolean {
  const seen = new Set<ts.Node>();
  const leadsBack = (methods: ReadonlyMap<ts.Node, DictMethod>): boolean => {
    for (const [declaration, next] of methods) {
      if (declaration === method.declaration) return true;
      if (seen.has(declaration)) continue;
      seen.add(declaration);
      if (leadsBack(methodsReferredTo(ctx, next))) return true;
    }
    return false;
  };
  if (!method.declaration) return false;
  if (leadsBack(methodsReferredTo(ctx, method))) return true;
  const carried = new Map<ts.Node, DictMethod>();
  call.arguments.forEach((a, i) =>
    forEachMethodNamedIn(
      a,
      (id, use) => {
        const methods = instanceNamed(id);
        if (methods) use(methods);
      },
      (m) => m.declaration && carried.set(m.declaration, m),
      () => methodsReadFrom(ctx, method, call, i)
    )
  );
  return leadsBack(carried);
}

/**
 * The instance methods that `n`, an argument, can carry into a body: all of an
 * instance it names, or those `reads` says are called there, and one it names
 * itself (`showList.show`).
 */
function forEachMethodNamedIn(
  n: ts.Node,
  withMethodsOf: (id: ts.Identifier, use: (methods: DictMethodMap["methods"]) => void) => void,
  use: (method: DictMethod) => void,
  reads?: () => ReadonlySet<string> | undefined
): void {
  // A call's own arguments are counted where that call is visited.
  if (ts.isCallExpression(n) || ts.isTypeNode(n)) return;
  if (ts.isIdentifier(n)) {
    withMethodsOf(n, (methods) => {
      const called = reads?.();
      for (const [name, m] of methods) if (!called || called.has(name)) use(m);
    });
  } else if (ts.isPropertyAccessExpression(n)) {
    const { expression, name } = n;
    if (ts.isIdentifier(expression)) {
      withMethodsOf(expression, (methods) => {
        const named = methods.get(name.text);
        if (named) use(named);
      });
    } else forEachMethodNamedIn(expression, withMethodsOf, use);
  } else ts.forEachChild(n, (c) => forEachMethodNamedIn(c, withMethodsOf, use));
}

/** {@link methodsReferredTo}'s answers, per file being transformed, by declaration. */
const methodReferences = new WeakMap<
  MacroContextImpl,
  Map<ts.Node, ReadonlyMap<ts.Node, DictMethod>>
>();

/**
 * The instance methods that calls in `method`'s inlined body can name, by
 * declaration: those it calls, and those an argument carries into a body that
 * is inlined too. `foldList.fold(tail, showList.show)` is a call of
 * `showList.show` once `fold`'s parameter is replaced, and so is
 * `F.fold(tail, showList.show)` once the parameter `F` is. A plain function's
 * parameters are never replaced, so its arguments don't count.
 *
 * Read from the method's declaration, where the checker says what each name
 * is; the copy that is inlined has only their text.
 */
function methodsReferredTo(
  ctx: MacroContextImpl,
  method: DictMethod
): ReadonlyMap<ts.Node, DictMethod> {
  const { declaration } = method;
  if (!declaration) return new Map();
  let known = methodReferences.get(ctx);
  if (!known) methodReferences.set(ctx, (known = new Map()));
  let references = known.get(declaration);
  if (!references) {
    references = collectMethodReferences(ctx, declaration);
    known.set(declaration, references);
  }
  return references;
}

function collectMethodReferences(
  ctx: MacroContextImpl,
  declaration: ts.Node
): ReadonlyMap<ts.Node, DictMethod> {
  const found = new Map<ts.Node, DictMethod>();
  const add = (m: DictMethod): void => {
    if (m.declaration) found.set(m.declaration, m);
  };
  const withMethodsOf = (id: ts.Identifier, use: (methods: DictMethodMap["methods"]) => void) => {
    const methods = methodsOfInstance(ctx, id);
    if (methods) use(methods);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (isReadFromParameterOf(ctx, callee, declaration)) {
        n.arguments.forEach((a) => forEachMethodNamedIn(a, withMethodsOf, add));
      } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        withMethodsOf(callee.expression, (methods) => {
          const called = methods.get(callee.name.text);
          if (!called) return;
          add(called);
          n.arguments.forEach((a, i) =>
            forEachMethodNamedIn(a, withMethodsOf, add, () => methodsReadFrom(ctx, called, n, i))
          );
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(declaration);
  return found;
}

/** The methods of the instance that the source identifier `id` names, if it is a known one. */
function methodsOfInstance(
  ctx: MacroContextImpl,
  id: ts.Identifier
): DictMethodMap["methods"] | undefined {
  // Asked about the name that declares it: for `{ x }` the checker takes
  // the name written there for the property's.
  const declared = valueSymbolOf(ctx, id)?.declarations?.[0];
  const name = declared && ts.getNameOfDeclaration(declared);
  return name && ts.isIdentifier(name)
    ? resolveDictForIdentifier(ctx, name, undefined, true)?.methods
    : undefined;
}

/** Is `e` a parameter of `fn`, or something read from or returned by one (`V.via`, `V().via`)? */
function isReadFromParameterOf(ctx: MacroContextImpl, e: ts.Expression, fn: ts.Node): boolean {
  let root = e;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isCallExpression(root) ||
    ts.isParenthesizedExpression(root) ||
    ts.isNonNullExpression(root) ||
    ts.isAsExpression(root)
  ) {
    root = root.expression;
  }
  if (!ts.isIdentifier(root)) return false;
  let declared: ts.Node | undefined = valueSymbolOf(ctx, root)?.valueDeclaration;
  while (declared && (ts.isBindingElement(declared) || ts.isBindingName(declared))) {
    declared = declared.parent;
  }
  return !!declared && ts.isParameter(declared) && declared.parent === fn;
}

/**
 * The members `callee` reads from the parameter that `call`'s argument at
 * `index` is for, when all it does with it is read members (`M.combine`) or
 * pass it to a known instance method that only does that. Undefined when the
 * parameter is used in any other way (stored, destructured) or can't be told:
 * any member may then be called.
 */
function methodsReadFrom(
  ctx: MacroContextImpl,
  callee: DictMethod,
  call: ts.CallExpression,
  index: number,
  asked: Set<ts.Node> = new Set()
): ReadonlySet<string> | undefined {
  const fn = callee.declaration;
  if (!fn || !ts.isFunctionLike(fn) || call.arguments.some(ts.isSpreadElement)) return undefined;
  const isThis = (p: ts.ParameterDeclaration): boolean =>
    ts.isIdentifier(p.name) && p.name.escapedText === "this";
  const parameter = fn.parameters.filter((p) => !isThis(p))[index];
  if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) return undefined;
  const { name } = parameter;
  const symbol = valueSymbolOf(ctx, name);
  const read = new Set<string>();
  // Passed round in a circle: what it reads is being collected already.
  if (asked.has(parameter)) return read;
  asked.add(parameter);
  const isOnlyReadBy = (next: ts.Node, n: ts.Identifier): boolean => {
    if (!ts.isCallExpression(next) || next.expression === n) return false;
    const { expression } = next;
    if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) {
      return false;
    }
    const called = methodsOfInstance(ctx, expression.expression)?.get(expression.name.text);
    const there = called && methodsReadFrom(ctx, called, next, next.arguments.indexOf(n), asked);
    there?.forEach((member) => read.add(member));
    return there !== undefined;
  };
  const onlyReads = (n: ts.Node): boolean => {
    if (ts.isTypeNode(n)) return true;
    if (ts.isIdentifier(n) && n !== name && n.text === name.text) {
      const other = valueSymbolOf(ctx, n);
      if (symbol && other && other !== symbol) return true;
      if (!ts.isPropertyAccessExpression(n.parent) || n.parent.expression !== n) {
        return isOnlyReadBy(n.parent, n);
      }
      read.add(n.parent.name.text);
      return true;
    }
    return !ts.forEachChild(n, (c) => !onlyReads(c));
  };
  return onlyReads(fn) ? read : undefined;
}

/** The symbol of the value a source identifier names; of `{ x }`'s, `x`'s and not the property's. */
function valueSymbolOf(ctx: MacroContextImpl, id: ts.Identifier): ts.Symbol | undefined {
  try {
    return ts.isShorthandPropertyAssignment(id.parent)
      ? ctx.typeChecker.getShorthandAssignmentValueSymbol(id.parent)
      : ctx.typeChecker.getSymbolAtLocation(id);
  } catch (error) {
    warnCheckerFailure(ctx, id, `resolving '${id.text}' in an instance method`, error);
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Post-pass DCE for derived instances
// ---------------------------------------------------------------------------

/**
 * Eliminate derived instance declarations that have no remaining references
 * after all call-site inlining is complete.
 *
 * Scans the transformed statements for:
 * 1. Derived instance declarations: `const eqPoint = { ... }`
 * 2. Registration calls: `Eq.registerInstance("Point", eqPoint)`
 *
 * If an instance variable has no references outside its own declarator and
 * registration call, the declarator (and the registration) are removed.
 *
 * Never removed (core#5): exported declarations (importers may use them),
 * sibling declarators in the same statement (`const a = {...}, VERSION = 3`
 * loses only `a`), and object literals whose evaluation could have side
 * effects (calls, spreads, computed keys …).
 */
export function eliminateDeadDerivedInstances(
  statements: ts.Statement[],
  inlinedInstanceNames: ReadonlySet<string>,
  verbose: boolean
): ts.Statement[] {
  if (inlinedInstanceNames.size === 0) return statements;

  interface Candidate {
    stmtIndex: number;
    decl: ts.VariableDeclaration;
    regIndex?: number;
  }
  const candidates = new Map<string, Candidate>();

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];

    if (
      ts.isVariableStatement(stmt) &&
      !stmt.modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DeclareKeyword
      )
    ) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          ts.isObjectLiteralExpression(decl.initializer) &&
          isSideEffectFreeObjectLiteral(decl.initializer) &&
          inlinedInstanceNames.has(decl.name.text)
        ) {
          candidates.set(decl.name.text, { stmtIndex: i, decl });
        }
      }
    }

    if (
      ts.isExpressionStatement(stmt) &&
      ts.isCallExpression(stmt.expression) &&
      ts.isPropertyAccessExpression(stmt.expression.expression) &&
      stmt.expression.expression.name.text === "registerInstance" &&
      stmt.expression.arguments.length >= 2
    ) {
      const lastArg = stmt.expression.arguments[stmt.expression.arguments.length - 1];
      if (ts.isIdentifier(lastArg) && candidates.has(lastArg.text)) {
        candidates.get(lastArg.text)!.regIndex = i;
      }
    }
  }

  if (candidates.size === 0) return statements;

  const deadDecls = new Set<ts.VariableDeclaration>();
  const removeStatements = new Set<number>();

  for (const [name, { stmtIndex, decl, regIndex }] of candidates) {
    let hasExternalRef = false;

    for (let i = 0; i < statements.length && !hasExternalRef; i++) {
      if (i === regIndex) continue;
      if (i === stmtIndex) {
        // Same statement: only OTHER declarators count, plus this one's own
        // initializer (a self-reference keeps it — conservative).
        const stmt = statements[i] as ts.VariableStatement;
        for (const d of stmt.declarationList.declarations) {
          if (d === decl) {
            if (d.initializer && containsIdentifierRef(d.initializer, name)) hasExternalRef = true;
          } else if (containsIdentifierRef(d, name)) {
            hasExternalRef = true;
          }
        }
        continue;
      }
      if (containsIdentifierRef(statements[i], name)) hasExternalRef = true;
    }

    if (!hasExternalRef) {
      deadDecls.add(decl);
      if (regIndex !== undefined) removeStatements.add(regIndex);
      if (verbose) {
        console.log(`[typesugar] DCE: removed fully-inlined instance '${name}'`);
      }
    }
  }

  if (deadDecls.size === 0) return statements;

  const out: ts.Statement[] = [];
  for (let i = 0; i < statements.length; i++) {
    if (removeStatements.has(i)) continue;
    const stmt = statements[i];
    if (
      ts.isVariableStatement(stmt) &&
      stmt.declarationList.declarations.some((d) => deadDecls.has(d))
    ) {
      const kept = stmt.declarationList.declarations.filter((d) => !deadDecls.has(d));
      if (kept.length === 0) continue;
      out.push(
        ts.factory.updateVariableStatement(
          stmt,
          stmt.modifiers,
          ts.factory.updateVariableDeclarationList(stmt.declarationList, kept)
        )
      );
      continue;
    }
    out.push(stmt);
  }
  return out;
}

/** Can evaluating this object literal be dropped without losing a side effect? */
function isSideEffectFreeObjectLiteral(obj: ts.ObjectLiteralExpression): boolean {
  const isPureValue = (e: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) {
      e = e.expression;
    }
    return (
      ts.isArrowFunction(e) ||
      ts.isFunctionExpression(e) ||
      ts.isIdentifier(e) ||
      ts.isStringLiteral(e) ||
      ts.isNumericLiteral(e) ||
      ts.isNoSubstitutionTemplateLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      e.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isObjectLiteralExpression(e) && isSideEffectFreeObjectLiteral(e))
    );
  };
  return obj.properties.every((p) => {
    if (p.name && ts.isComputedPropertyName(p.name)) return false;
    if (ts.isPropertyAssignment(p)) return isPureValue(p.initializer);
    if (ts.isShorthandPropertyAssignment(p)) return !p.objectAssignmentInitializer;
    return ts.isMethodDeclaration(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p);
  });
}

function containsIdentifierRef(node: ts.Node, name: string): boolean {
  if (ts.isIdentifier(node) && node.text === name) return true;

  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && containsIdentifierRef(child, name)) {
      found = true;
    }
  });

  return found;
}
