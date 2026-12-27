/**
 * Instance Resolver — Scala 3-style typeclass instance resolution.
 *
 * Given a typeclass name and a target type, finds the best instance in scope
 * by searching local declarations, explicit imports, and imported module exports.
 * An instance matches a type with the same fields (`one-type.ts`), whatever the names.
 *
 * Resolution precedence (highest first):
 * 1. Local scope — @impl-annotated values in the current file (incl. non-exported)
 * 2. Explicit imports — values imported by name
 * 3. Module-level search — scanning all exports of imported modules
 * 4. The typeclass's own package ({@link resolveFromTypeclassHome}), for
 *    summon/implicit: a typeclass reached through a re-export finds its
 *    instances where it is declared
 *
 * Resolution is purely scope-based — there is no process-global registry
 * fallback (PEP-052): a file's behavior depends only on its own imports and the
 * instances visible in their modules.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  getOrCreateWeak,
  isSyntheticNode,
  packageNameOfSourceFile,
  resolveModuleInProgram,
  TS9001,
  declaringFiles,
  fileOfModule,
} from "@typesugar/core";
import { getDerivedCallCheck } from "./derived-call-check.js";
import {
  firstUnresolvedTagReport,
  followTypeclassSymbol,
  instanceTypeclassRef,
  isSameTypeclass,
  sameTypeclassRef,
  STD_FLATMAP,
  STD_PAR_COMBINE,
  typeclassCacheKey,
  typeclassKeyName,
  typeclassRefOf,
  type TypeclassArg,
  type TypeclassRef,
} from "./typeclass-identity.js";

export {
  followTypeclassSymbol,
  resolveTypeclassSymbol,
  resolveTypeclassNameAt,
  typeclassKeyName,
  typeclassRefOf,
  typeclassRefFromTypeName,
  isSameTypeclass,
  sameTypeclassRef,
  type TypeclassArg,
  type TypeclassRef,
} from "./typeclass-identity.js";
import {
  InstanceScanner,
  instanceScanner as defaultScanner,
  type ScannedInstance,
  type DoNotationMeta,
  type ScannerCheckerFailure,
} from "./instance-scanner.js";
import { isBuiltinObjectSymbol, isBuiltinObjectType } from "./derived-in-place.js";
import {
  isGenericDeclaration,
  isSameDeclaration,
  typeFunctionResult,
} from "./type-declarations.js";
import { isOneType, isOtherUse, isSameReference, whyNotServed } from "./one-type.js";
import {
  instanceArgumentFits,
  withDefaultArguments,
  typeclassArguments,
  typeParameterUses,
  type TypeParameterUses,
  type WantedArgument,
} from "./type-arguments.js";

// ============================================================================
// Types
// ============================================================================

export type ResolutionSource = "local-scope" | "explicit-import" | "module-scan";

export interface ResolvedInstance {
  kind: "resolved";
  typeclassName: string;
  forType: ts.Type;
  forTypeString: string;
  exportName: string;
  sourceModule: string;
  source: ResolutionSource;
  importSpecifier?: string;
  /**
   * The name the instance is bound to in the CURRENT file, when it is
   * explicitly imported (`import { showPoint as sp }` → `"sp"`). Undefined for
   * local-scope and module-scan hits. Use {@link buildInstanceReference} rather
   * than reading `exportName` directly when emitting a reference.
   */
  localName?: string;
  /** True when the explicit import that brings it into scope is `import type`. */
  typeOnlyImport?: boolean;
  /**
   * The instance is declared for the requested type ITSELF (the same symbol,
   * after alias resolution), not only for a type of the same structure. Breaks
   * a tie between structurally identical types (see {@link pickResult}).
   */
  sameTypeIdentity?: boolean;
  /** The type the instance is declared for, which `forType` only has to match. */
  declaredFor?: ts.Type;
  /** The declaration the instance comes from ({@link ScannedInstance.origin}). */
  origin?: ts.Node;
  /**
   * The instance is a value bound in scope at the use site, a generic
   * function's dictionary (`c: Calc<A>`), not a declared instance: its
   * methods are not known, and `exportName` is the binding's name
   * ({@link resolveDictionaryInScope}).
   */
  binding?: boolean;
}

export interface AmbiguousInstances {
  kind: "ambiguous";
  typeclassName: string;
  forType: ts.Type;
  candidates: ResolvedInstance[];
}

export type ResolutionResult = ResolvedInstance | AmbiguousInstances | undefined;

// ============================================================================
// Import Map
// ============================================================================

interface NamedImportBinding {
  /** The name exported by the module (`showPoint` in `{ showPoint as sp }`). */
  exportName: string;
  /** The local binding name in the importing file (`sp`). */
  localName: string;
  /** `import type { ... }` or `import { type x }` — not usable as a value. */
  typeOnly: boolean;
}

interface ImportMapEntry {
  specifier: string;
  resolvedPath: string;
  namedImports: NamedImportBinding[];
  /** `import x from "./m.js"`. {@link instancesInScope} reads it; `summon` doesn't yet (PEP-073 Wave 1). */
  defaultImport?: NamedImportBinding;
}

// Keyed per program (and per file within a program) so watch/LSP rebuilds — which
// produce a fresh program — invalidate automatically and never serve a stale map
// for an edited file.
const importMapCache = new WeakMap<ts.Program, Map<string, ImportMapEntry[]>>();

function importMapCacheFor(program: ts.Program): Map<string, ImportMapEntry[]> {
  return getOrCreateWeak(importMapCache, program, () => new Map());
}

function getImportMap(
  ctx: Pick<MacroContext, "typeChecker" | "program" | "sourceFile">
): ImportMapEntry[] {
  const cache = importMapCacheFor(ctx.program);
  const key = ctx.sourceFile.fileName;
  const cached = cache.get(key);
  if (cached) return cached;

  const checker = ctx.typeChecker;
  const entries: ImportMapEntry[] = [];
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;

    const specifier = (stmt.moduleSpecifier as ts.StringLiteral).text;

    // Resolve via the checker (respects the program's module resolution — works
    // for on-disk and virtual/in-memory hosts alike). A module the checker has
    // no symbol for (a script with no exports) is resolved through the
    // program's own host, never the disk behind the program's back.
    const moduleSymbol = checker.getSymbolAtLocation(stmt.moduleSpecifier);
    const moduleFile = fileOfModule(moduleSymbol);
    const resolvedPath =
      moduleFile?.fileName ??
      resolveModuleInProgram(ctx.program, specifier, ctx.sourceFile)?.fileName;
    if (!resolvedPath) continue;

    const namedImports: NamedImportBinding[] = [];
    const clause = stmt.importClause;
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        namedImports.push({
          exportName: (el.propertyName ?? el.name).text,
          localName: el.name.text,
          typeOnly: clause.isTypeOnly || el.isTypeOnly,
        });
      }
    }

    const defaultImport = clause?.name && {
      exportName: "default",
      localName: clause.name.text,
      typeOnly: clause.isTypeOnly,
    };
    entries.push({ specifier, resolvedPath, namedImports, defaultImport });
  }

  cache.set(key, entries);
  return entries;
}

/**
 * Clear resolver caches. Per-program caches invalidate automatically when their
 * program is collected; this remains for explicit test isolation (it cannot clear
 * a WeakMap, so it is now a no-op kept for API compatibility — still called by
 * transformer/std/macros tests, so not removed).
 */
export function clearResolverCache(): void {
  // No-op: importMapCache is a WeakMap<Program> and self-invalidates per program.
}

// ============================================================================
// Type Matching
// ============================================================================

/**
 * Which instances serve a value of a type. `"one-type"`: the type's own, and
 * those for a type that leaves no part of the value unread
 * ({@link whyNotServed}). `"assignable"`: any for a type that values can pass
 * to and from, such as `Note` for a `Memo` with one more optional field.
 */
export type InstanceMatch = "one-type" | "assignable";

/** Does an instance declared for `candidateType` serve a value of type `fieldType`? */
export function isTypeMatch(
  typeChecker: ts.TypeChecker,
  fieldType: ts.Type,
  candidateType: ts.Type | undefined,
  onFailure: ScannerCheckerFailure,
  match: InstanceMatch = "one-type"
): candidateType is ts.Type {
  if (!candidateType) return false;

  // `any` (including the checker's error type for an unresolvable type
  // argument, e.g. a bare generic `Array` in `Functor<Array>`) is assignable
  // both ways to every type, so without this guard it "matches" whichever
  // instance is scanned first — a silently wrong instance (docs review C#6).
  // `any` only matches an instance declared for `any`.
  if ((fieldType.flags & ts.TypeFlags.Any) !== (candidateType.flags & ts.TypeFlags.Any)) {
    return false;
  }

  const any = match === "assignable";
  const isSame = (a: ts.Type, b: ts.Type) => (any ? sameType : isOneType)(typeChecker, a, b);
  return (
    (sameType(typeChecker, fieldType, candidateType) &&
      (any || !whyNotServed(typeChecker, fieldType, candidateType))) ||
    isDefaultInstantiation(typeChecker, fieldType, candidateType, onFailure, isSame) ||
    isDefaultInstantiation(typeChecker, candidateType, fieldType, onFailure, isSame)
  );
}

/**
 * Would an instance declared for `instanceType` change what the resolver does
 * for another type, `type`? It serves that one too, or is named in an error
 * where an operator was native before ({@link reportNearInstance}).
 */
export function servesAnotherType(
  checker: ts.TypeChecker,
  type: ts.Type,
  instanceType: ts.Type,
  onFailure: ScannerCheckerFailure
): boolean {
  if (type === instanceType) return false;
  // One declaration, and not an instantiation of it: the same type.
  const generic = [type, instanceType].some(
    (t) => t.aliasTypeArguments?.length || (t as ts.TypeReference).typeArguments?.length
  );
  if (!generic && isSameTypeIdentity(checker, type, instanceType)) return false;
  return isTypeMatch(checker, type, instanceType, onFailure, "assignable");
}

function sameType(checker: ts.TypeChecker, a: ts.Type, b: ts.Type): boolean {
  return checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
}

/**
 * Is `candidateType` the requested type itself, by identity: the same type
 * object, or the same declaring symbol (alias, class, interface) after
 * import-alias resolution. Compared by symbol, not by name (CLAUDE.md
 * "Deciding what a type is"): `class UserId` and `class Email` with the same
 * fields are mutually assignable, but they are different symbols. Two uses of
 * one generic type share a symbol, and are told apart by their arguments, also
 * where no field has them: `Page<string>` isn't `Page<User>`.
 */
function isSameTypeIdentity(
  checker: ts.TypeChecker,
  fieldType: ts.Type,
  candidateType: ts.Type | undefined
): boolean {
  if (!candidateType) return false;
  if (isSameReference(checker, fieldType, candidateType)) return true;
  const a = typeSymbol(checker, fieldType);
  return (
    a !== undefined &&
    a === typeSymbol(checker, candidateType) &&
    !isOtherUse(checker, fieldType, candidateType)
  );
}

function typeSymbol(checker: ts.TypeChecker, t: ts.Type): ts.Symbol | undefined {
  const sym = t.aliasSymbol ?? t.symbol;
  if (!sym) return undefined;
  return sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}

/**
 * Is `inst` the default instantiation of the generic declared type
 * `declared`? `/** @impl Clone<Feature> *\/` names `interface Feature<G =
 * Geometry, P = Props>` bare, and the scanner resolves a bare name to the
 * declared type `Feature<G, P>` (which HKT instances such as `@impl
 * FlatMap<Box>` rely on), while a value typed `Feature` has
 * `Feature<Geometry, Props>`: TypeScript reads the bare name as its
 * defaults. Only for a generic whose type parameters ALL have defaults, and
 * only when every argument of `inst` is its parameter's default, by `isSame`.
 */
export function isDefaultInstantiation(
  checker: ts.TypeChecker,
  inst: ts.Type,
  declared: ts.Type,
  onFailure: ScannerCheckerFailure,
  isSame = (a: ts.Type, b: ts.Type) => sameType(checker, a, b)
): boolean {
  const sym = declared.aliasSymbol ?? declared.symbol;
  if (!sym || inst === declared) return false;
  if (inst.aliasSymbol !== sym && (declared.aliasSymbol || inst.symbol !== sym)) return false;
  const decl = sym.declarations?.find(isGenericDeclaration);
  if (!decl?.typeParameters.every((tp) => tp.default)) return false;
  const params = decl.typeParameters;
  try {
    if (checker.getDeclaredTypeOfSymbol(sym) !== declared) return false;
    const args =
      inst.aliasSymbol === sym
        ? inst.aliasTypeArguments
        : !declared.aliasSymbol && inst.symbol === sym && (inst as ts.TypeReference).target
          ? checker.getTypeArguments(inst as ts.TypeReference)
          : undefined;
    // A class/interface reference may carry its `this` type as a last argument.
    if (!args || args.length < params.length) return false;
    return params.every((tp, i) => isSame(args[i], checker.getTypeFromTypeNode(tp.default!)));
  } catch (error) {
    // A declaration the checker can't resolve: no match, so an instance
    // declared for `Box` may not be found for `Box<string>`. Said, not
    // swallowed (CLAUDE.md).
    onFailure(decl, error, `matching '${sym.name}' against its default type arguments`);
    return false;
  }
}

// ============================================================================
// Resolver
// ============================================================================

/**
 * Resolve a typeclass instance for a given type.
 *
 * Searches the scope using Scala 3-style precedence rules:
 * local scope > explicit imports > module-level search.
 *
 * @param ctx - The macro context (provides program, typeChecker, sourceFile)
 * @param tcName - Typeclass name (e.g., "Ord")
 * @param forType - The actual ts.Type to find an instance for
 * @param scanner - Optional scanner instance (defaults to the singleton)
 * @param excludeLocal - A top-level declaration of the current file to leave
 *   out: the instance whose initializer is being expanded (`/** @impl
 *   Clone<Feature> *\/ export const cloneFeature = summon<Clone<Feature>>()`
 *   must not resolve to `cloneFeature` itself, which would be `const x = x`).
 * @param useSite - The expression that will reference the instance (an
 *   operator, a `summon`/`implicit()` call). Given, a `@derive` companion of a
 *   type declared in this file is found from its annotation even before the
 *   derive has expanded (a use above the declaration), unless the use runs
 *   at module top level before the companion is assigned (see
 *   {@link companionAssignedBefore}). Without it, only an already-expanded
 *   companion is found (`getSynthesized`), as before.
 * @param match - Which instances serve `forType`. Only `Clone`'s derive asks
 *   for `"assignable"` ones; {@link findNearInstances} names them in errors.
 */
export function resolveInstance(
  ctx: MacroContext,
  tc: TypeclassArg,
  forType: ts.Type,
  scanner: InstanceScanner = defaultScanner,
  excludeLocal?: string,
  useSite?: ts.Node,
  match: InstanceMatch = "one-type"
): ResolutionResult {
  const ref = typeclassRefOf(tc);
  const typeChecker = ctx.typeChecker;
  const inStages = (type: ts.Type, identityOnly: boolean) =>
    resolveInStages(ctx, ref, type, scanner, excludeLocal, identityOnly, match, useSite);

  // An enum, or a member of one (`Color.Green`, a `c: Color` narrowed to
  // `Color.Blue`), is mutually assignable with `number` (or `string`), so the
  // primitive's instance "matches" it too, and for a member it was the ONLY
  // match: `Color.Green.show()` became `showNumber.show(...)` beside an `@impl
  // Show<Color>`. The enum's own instance is looked for first, by symbol
  // identity (CLAUDE.md "by identity"), in every stage; only when there is
  // none does the ordinary (assignability) search below fall back to the
  // primitive's.
  const enumType = enumTypeOf(typeChecker, forType);
  if (enumType) {
    const own = inStages(enumType, true);
    if (own) return own;
  }
  // The same holds for any named type: an instance declared for the type
  // itself (by symbol) wins over one that only matches structurally, in
  // EVERY stage — not just within one. Otherwise a local `Eq<Vec>` (Vec of
  // the same shape as Point) was picked for a `Point` by the local stage
  // before the imports stage could find the imported `Eq<Point>`
  // (audit/FABLE-AUDIT-2026-11.md F15). Skipped where it can't find anything
  // the pass below wouldn't: a primitive (no symbol), an anonymous object
  // type (its `__type`/`__object` symbol is no declaration an instance can
  // name), and an enum (searched by identity just above).
  const own = typeSymbol(typeChecker, forType);
  if (
    !enumType &&
    own &&
    !(own.flags & (ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral))
  ) {
    const exact = inStages(forType, true);
    if (exact) return exact;
  }
  return inStages(forType, false);
}

/**
 * Why each instance of `tc` that takes values of type `forType` doesn't serve
 * them ("`eqNote` is for Note, which has no `by`"): for an error, when {@link
 * resolveInstance} has found none. Searched where it searches, and with
 * `inHome` also in the typeclass's own package, as `summon` and `implicit()` do.
 */
export function findNearInstances(
  ctx: MacroContext,
  tc: TypeclassArg,
  forType: ts.Type,
  useSite?: ts.Node,
  inHome = false
): readonly string[] {
  const ref = typeclassRefOf(tc);
  const found =
    resolveInstance(ctx, ref, forType, defaultScanner, undefined, useSite, "assignable") ??
    (inHome &&
      ref.symbol &&
      resolveFromTypeclassHome(ctx, ref.symbol, ref, forType, defaultScanner, "assignable").result);
  if (!found) return [];
  const checker = ctx.typeChecker;
  const all = found.kind === "ambiguous" ? found.candidates : [found];
  return all.flatMap(({ localName, exportName, declaredFor }) => {
    const isBuiltin = (t: ts.Type) => isBuiltinObjectType(ctx.program, t);
    const why = declaredFor && whyNotServed(checker, forType, declaredFor, isBuiltin);
    if (!why) return [];
    const own = checker.typeToString(declaredFor);
    return [`\`${localName ?? exportName}\` is for ${own}, which ${why()}`];
  });
}

/** What to do when only {@link findNearInstances} finds one, for an error on a `type`. */
export function nearInstanceAdvice(ctx: MacroContext, tcName: string, type: ts.Type): string {
  const name = ctx.typeChecker.typeToString(type);
  return `Derive ${tcName} for ${name}, or write an instance for it.`;
}

/**
 * Report that `use` (`'===' on 'Memo'`) has only instances of `candidates`
 * that would not read all of the operand. Left alone, the operator would
 * compare references, and TypeScript's error on `memo.equals(…)` doesn't say
 * that an instance was refused. False when there is none, and nothing said.
 */
export function reportNearInstance(
  ctx: MacroContext,
  at: ts.Node,
  use: string,
  candidates: readonly { readonly typeclass: TypeclassRef }[],
  types: readonly ts.Type[],
  useSite?: ts.Node
): boolean {
  for (const { typeclass } of candidates) {
    for (const type of types) {
      const near = findNearInstances(ctx, typeclass, type, useSite);
      if (near.length === 0) continue;
      const { name } = typeclass;
      const builder = ctx
        .diagnostic(TS9001)
        .at(at)
        .withArgs({ typeclass: name, type: ctx.typeChecker.typeToString(type) })
        .note(`${use} dispatches to ${name}, and no ${name} in scope reads all of the value`);
      for (const why of near) builder.note(why);
      builder.help(nearInstanceAdvice(ctx, name, type)).emit();
      return true;
    }
  }
  return false;
}

/**
 * The instance an operator on an operand of type `forType` dispatches to at
 * `useSite`: for a type parameter (`a + b` with `a: A` in generic code), the
 * dictionary in scope ({@link resolveDictionaryInScope}); otherwise, or when
 * there is none, {@link resolveInstance}. Shared by the operator rewrite, its
 * chain typing and the diagnostic filter, so all three decide alike.
 */
export function resolveOperatorInstance(
  ctx: MacroContext,
  tc: TypeclassArg,
  forType: ts.Type,
  useSite: ts.Node
): ResolutionResult {
  const ref = typeclassRefOf(tc);
  const tcName = ref.name;
  if (forType.flags & ts.TypeFlags.TypeParameter) {
    const dict = resolveDictionaryInScope(ctx, ref, forType, useSite);
    if (dict) return dict;
  }
  return resolveInstance(ctx, ref, forType, undefined, undefined, useSite);
}

/**
 * Per checker, per scope node: the parameters and variables of this file
 * visible there. What `getSymbolsInScope` returns depends only on the
 * enclosing scopes, not on the position inside one.
 */
const localsInScopeCache = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, ts.Symbol[]>>();

/** The nearest node that opens a scope: a block, function, class, loop, catch clause or file. */
function scopeNodeOf(node: ts.Node): ts.Node {
  let n = node.parent;
  while (
    n &&
    !ts.isBlock(n) &&
    !ts.isFunctionLike(n) &&
    !ts.isSourceFile(n) &&
    !ts.isModuleBlock(n) &&
    !ts.isCaseBlock(n) &&
    !ts.isCatchClause(n) &&
    !ts.isClassLike(n) &&
    !ts.isForStatement(n) &&
    !ts.isForInStatement(n) &&
    !ts.isForOfStatement(n)
  ) {
    n = n.parent;
  }
  return n ?? node.getSourceFile();
}

/**
 * A generic function's typeclass dictionary for the type parameter
 * `typeParam`, in scope at `useSite`: a parameter or variable of this file
 * whose type is `TC<typeParam>` (`c: Calc<A>`, an enclosing function's
 * `calculator: Calc<A>`, `const { calculator } = holder`, or through an alias
 * `type MyCalc<T> = Calc<T>`). The typeclass by identity
 * ({@link followTypeclassSymbol}, compared as {@link isSameTypeclass}); the
 * type argument by identity (the same type parameter).
 *
 * Visibility is the checker's (`getSymbolsInScope`), so a binding an inner
 * scope shadows is not found, and a variable is used only below its
 * declaration (not in its own initializer, nor before it in its block).
 * Returns the binding as a `local-scope` instance named by the binding
 * ({@link ResolvedInstance.binding}), ambiguous when two bindings fit, or
 * undefined. Only real nodes reach the checker (CLAUDE.md).
 */
export function resolveDictionaryInScope(
  ctx: MacroContext,
  tc: TypeclassArg,
  typeParam: ts.Type,
  useSite: ts.Node
): ResolutionResult {
  const ref = typeclassRefOf(tc);
  const tcName = ref.name;
  if (isSyntheticNode(useSite)) return undefined;
  const checker = ctx.typeChecker;
  const sourceFile = useSite.getSourceFile();
  const locals = getOrCreateWeak(
    getOrCreateWeak(localsInScopeCache, checker, () => new WeakMap<ts.Node, ts.Symbol[]>()),
    scopeNodeOf(useSite),
    () =>
      checker
        .getSymbolsInScope(
          useSite,
          ts.SymbolFlags.FunctionScopedVariable | ts.SymbolFlags.BlockScopedVariable
        )
        .filter((s) => {
          // Most are globals.
          if (!declaringFiles(s).includes(sourceFile)) return false;
          const d = s.valueDeclaration;
          return (
            !!d &&
            d.getSourceFile() === sourceFile &&
            (ts.isParameter(d) || ts.isVariableDeclaration(d) || ts.isBindingElement(d))
          );
        })
  );
  const start = useSite.getStart();
  const found: Array<{ symbol: ts.Symbol; decl: ts.Declaration }> = [];
  for (const symbol of locals) {
    const decl = symbol.valueDeclaration!;
    // A destructured binding is declared once its whole declaration is.
    let whole: ts.Node = decl;
    while (
      ts.isBindingElement(whole) ||
      ts.isObjectBindingPattern(whole) ||
      ts.isArrayBindingPattern(whole)
    ) {
      whole = whole.parent;
    }
    if (!ts.isParameter(whole) && whole.getEnd() > start) continue;
    if (
      isDictionaryType(checker, checker.getTypeOfSymbolAtLocation(symbol, useSite), ref, typeParam)
    ) {
      found.push({ symbol, decl });
    }
  }
  if (found.length === 0) return undefined;
  const forTypeString = checker.typeToString(typeParam);
  const resolved = found.map(
    ({ symbol, decl }): ResolvedInstance => ({
      kind: "resolved",
      typeclassName: tcName,
      forType: typeParam,
      forTypeString,
      exportName: symbol.name,
      sourceModule: sourceFile.fileName,
      source: "local-scope",
      origin: decl,
      binding: true,
    })
  );
  return resolved.length === 1
    ? resolved[0]
    : { kind: "ambiguous", typeclassName: tcName, forType: typeParam, candidates: resolved };
}

/**
 * `t` is `TC<typeParam>` for the typeclass keyed `tcName`: a reference to it
 * (an alias of an interface typeclass resolves to one), or an alias whose
 * chain carries `typeParam` through to the typeclass's own type argument
 * ({@link aliasArgumentForTypeclass}): `type MyCalc<T> = Calc<T>`, not
 * `type CalcOfList<T> = Calc<T[]>`.
 */
function isDictionaryType(
  checker: ts.TypeChecker,
  t: ts.Type,
  ref: TypeclassRef,
  typeParam: ts.Type
): boolean {
  const typeclassOf = (start: ts.Symbol | undefined): ts.Symbol | undefined => {
    const tc = followTypeclassSymbol(checker, start);
    if (!tc) return undefined;
    // By identity when the caller knows the typeclass's declaration.
    return isSameTypeclass(
      { typeclassName: typeclassKeyName(checker, start, tc), typeclass: tc },
      ref
    )
      ? tc
      : undefined;
  };
  if (
    t.flags & ts.TypeFlags.Object &&
    (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
  ) {
    const args = checker.getTypeArguments(t as ts.TypeReference);
    if (args[0] === typeParam && typeclassOf(t.symbol)) return true;
  }
  const tc = typeclassOf(t.aliasSymbol);
  if (!tc || !t.aliasSymbol || !t.aliasTypeArguments) return false;
  const index = aliasArgumentForTypeclass(checker, t.aliasSymbol, tc, 0);
  return index !== undefined && t.aliasTypeArguments[index] === typeParam;
}

/**
 * Which of `alias`'s type arguments becomes the typeclass `tc`'s first:
 * 0 at `tc` itself; through `type A<..., T, ...> = B<T, ...>`, the position
 * of the type parameter `B`'s one is, by identity. Undefined when the chain
 * passes anything else there (`Calc<T[]>`), or isn't a plain alias chain.
 */
function aliasArgumentForTypeclass(
  checker: ts.TypeChecker,
  alias: ts.Symbol,
  tc: ts.Symbol,
  depth: number
): number | undefined {
  let sym = alias;
  if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (sym === tc) return 0;
  if (depth >= 8) return undefined;
  const decl = sym.declarations?.find(ts.isTypeAliasDeclaration);
  if (!decl || !ts.isTypeReferenceNode(decl.type) || !decl.typeParameters) return undefined;
  const next = checker.getSymbolAtLocation(decl.type.typeName);
  if (!next) return undefined;
  const inner = aliasArgumentForTypeclass(checker, next, tc, depth + 1);
  const argNode = inner === undefined ? undefined : decl.type.typeArguments?.[inner];
  if (!argNode) return undefined;
  const argType = checker.getTypeFromTypeNode(argNode);
  const index = decl.typeParameters.findIndex((tp) => {
    const tpSym = checker.getSymbolAtLocation(tp.name);
    return !!tpSym && checker.getDeclaredTypeOfSymbol(tpSym) === argType;
  });
  return index === -1 ? undefined : index;
}

function resolveInStages(
  ctx: MacroContext,
  ref: TypeclassRef,
  forType: ts.Type,
  scanner: InstanceScanner,
  excludeLocal: string | undefined,
  identityOnly: boolean,
  match: InstanceMatch,
  useSite?: ts.Node
): ResolutionResult {
  const forTypeString = ctx.typeChecker.typeToString(forType);

  // Stage 1: Local scope
  const localResult = resolveFromLocalScope(
    ctx,
    ref,
    forType,
    forTypeString,
    scanner,
    excludeLocal,
    identityOnly,
    match,
    useSite
  );
  if (localResult) return localResult;

  // Stage 2 & 3: Imports (explicit and module-level)
  return resolveFromImports(ctx, ref, forType, forTypeString, scanner, identityOnly, match);
}

/**
 * The enum `t` is, or whose member(s) it is: the enum type itself, an enum
 * member's literal type, or a union of one enum's members. Decided by the
 * type's flags and the checker's own widening (`getBaseTypeOfLiteralType`
 * maps an enum member to its enum), not by printed text. Undefined for
 * anything else, including a union spanning two enums.
 */
export function enumTypeOf(checker: ts.TypeChecker, t: ts.Type): ts.Type | undefined {
  const isEnumLike = (m: ts.Type) => (m.flags & ts.TypeFlags.EnumLike) !== 0;
  if (!(isEnumLike(t) || (t.isUnion() && t.types.every(isEnumLike)))) return undefined;
  const base = checker.getBaseTypeOfLiteralType(t);
  const sym = base.symbol;
  return sym && sym.flags & ts.SymbolFlags.Enum ? base : undefined;
}

/**
 * The scan hits minus `derived<TC<T>>()` consts whose derivation failed: the
 * scanner registers such a const by its call, before (or without) its
 * expansion, and a failed one is the un-expanded stub, not an instance
 * (summon resolved to it and emitted `const s = m`).
 */
const reportedScanFailures = new WeakMap<ts.SourceFile, Set<string>>();

/**
 * The scanner's checker-failure callback for a resolution in `ctx`'s file: a
 * warning (CLAUDE.md: a caught checker failure that degrades must leave a
 * trace), at the node when it is in this file, else at the file, naming the
 * other file. The scanner reports each failure once.
 */
export function scanWarnings(ctx: MacroContext): ScannerCheckerFailure {
  return (node, error, what, kind) => {
    const sf = isSyntheticNode(node) ? undefined : node.getSourceFile?.();
    // Once per (node, what) per file: one resolution asks again for every
    // candidate, and every resolution in the file builds its own callback.
    let seen = reportedScanFailures.get(ctx.sourceFile);
    if (!seen) reportedScanFailures.set(ctx.sourceFile, (seen = new Set()));
    const key = `${sf?.fileName ?? ""}\0${sf ? node.pos : -1}\0${what}`;
    if (seen.has(key)) return;
    seen.add(key);
    const here = sf === ctx.sourceFile && !isSyntheticNode(node);
    // This file's own tag may already have been reported by the `@impl` macro.
    if (kind === "unresolved" && here && !firstUnresolvedTagReport(ctx.program, node)) return;
    ctx.reportWarning(
      here ? node : ctx.sourceFile,
      `typesugar skipped ${what}${here || !sf ? "" : ` (in ${sf.fileName})`} while looking for ` +
        (kind === "unresolved"
          ? `typeclass instances: ${error}.`
          : `typeclass instances: the type checker failed (${error}).`)
    );
  };
}

function dropFailedDerivations(
  ctx: MacroContext,
  scanned: readonly ScannedInstance[]
): ScannedInstance[] {
  const check = getDerivedCallCheck();
  if (!check || !scanned.some((i) => i.detectedVia === "derived-call")) return [...scanned];
  return scanned.filter(
    (inst) =>
      inst.detectedVia !== "derived-call" ||
      !inst.origin ||
      !ts.isVariableDeclaration(inst.origin) ||
      check(ctx, inst.origin)
  );
}

function resolveFromLocalScope(
  ctx: MacroContext,
  ref: TypeclassRef,
  forType: ts.Type,
  forTypeString: string,
  scanner: InstanceScanner,
  excludeLocal: string | undefined,
  identityOnly: boolean,
  match: InstanceMatch,
  useSite?: ts.Node
): ResolutionResult {
  const typeChecker = ctx.typeChecker;
  const sourceFile = ctx.sourceFile;

  // Scan the file's top-level declarations directly (not just module exports), so
  // a `@impl` const that is in local scope but NOT exported is still
  // found — and found independent of declaration order. This is the registry-free
  // replacement for instances the global registry used to provide.
  const allScanned = dropFailedDerivations(
    ctx,
    scanner.scanLocalFile(typeChecker, sourceFile, ctx.program, scanWarnings(ctx))
  );
  const scanned =
    excludeLocal === undefined
      ? allScanned
      : allScanned.filter((inst) => inst.exportName !== excludeLocal);
  // Also check instances synthesized during THIS transform pass (e.g. a
  // `@derive(Eq)` companion) — invisible to the scan above, since that reads
  // the pre-transform source text and the companion doesn't exist there yet.
  const synthesized = scanner.getSynthesized(ctx.program, sourceFile.fileName);
  // And, for a use site, the companions this file's `@derive` annotations
  // will generate, so a use ABOVE the declaration (visited before the derive
  // expands) finds `P.Eq` as a use below it does. One already synthesized is
  // the same instance: not added twice.
  const annotated = useSite
    ? scanner
        .scanLocalDeriveCompanions(typeChecker, sourceFile, ctx.program, scanWarnings(ctx))
        .filter(
          (inst) =>
            isSameTypeclass(inst, ref) &&
            !synthesized.some(
              (s) =>
                s.exportName === inst.exportName && isSameTypeclass(s, instanceTypeclassRef(inst))
            ) &&
            (!inst.origin ||
              companionAssignedBefore(useSite, inst.origin, typeChecker, scanWarnings(ctx)))
        )
    : [];
  const candidates =
    synthesized.length > 0 || annotated.length > 0
      ? [...scanned, ...synthesized, ...annotated]
      : scanned;
  const matches = filterMatches(
    typeChecker,
    candidates,
    ref,
    forType,
    forTypeString,
    sourceFile.fileName,
    "local-scope",
    scanWarnings(ctx),
    undefined,
    identityOnly,
    match
  );

  return pickResult(matches, ref.name, forType);
}

/**
 * Whether the `@derive` companion generated right after `typeDecl` (in the
 * same file) holds its value when `useSite` runs.
 *
 * A use below the declaration always does. A use above it does only when it
 * cannot run before the declaration is reached -- conservatively, when some
 * function enclosing it is DEFERRED (see `isDeferredFunction`): bound to a
 * name (a function declaration, a `const f = () => ...`, a class's method,
 * accessor, constructor or instance property initializer -- bound through
 * its class), and that name is not referenced anywhere above the
 * declaration except from inside another deferred function. An immediately
 * invoked function (`(() => a === b)()`), a callback passed to a call at top
 * level (`xs.filter(v => v === q)`) and a function called above the
 * declaration all run before the companion's namespace is assigned (`P` is
 * still undefined there), so a reference to it would throw at run time: those
 * get "not assigned yet" (TS9001) at compile time instead (review 5, item 4).
 * So do a class's definition-time parts -- static initializers and blocks,
 * computed member names, decorators -- and a member a decorator receives (it
 * may call it then); a reference to the class from its own definition-time
 * parts counts as a use above the declaration (review 6), of what that
 * reference runs (`isDeferredMember`, review 7).
 *
 * The references are found through the checker, by symbol, not by name. An
 * `export { f }` above the declaration does not count (it doesn't call `f`);
 * a call through a circular import during module evaluation is not modelled.
 */
export function companionAssignedBefore(
  useSite: ts.Node,
  typeDecl: ts.Node,
  checker: ts.TypeChecker,
  /**
   * Told when a checker call fails and the check assumes the conservative
   * answer (the use may run first): the caller reports it (CLAUDE.md — a
   * caught checker failure that degrades leaves a visible trace). Once per
   * kind of failure per call.
   */
  onCheckerFailure?: ScannerCheckerFailure
): boolean {
  const site = isSyntheticNode(useSite) ? ts.getOriginalNode(useSite) : useSite;
  const sourceFile = typeDecl.getSourceFile();
  // A generated node with no original has no position to judge: as before.
  if (isSyntheticNode(site) || site.getSourceFile() !== sourceFile) return true;
  if (site.pos >= typeDecl.end) return true;
  const reported = new Set<string>();
  return runsOnlyLater(site, {
    checker,
    sourceFile,
    declEnd: typeDecl.end,
    verdicts: new Map(),
    memberVerdicts: new Map(),
    checkerFailed: (node, error, what) => {
      if (reported.has(what)) return;
      reported.add(what);
      onCheckerFailure?.(node, error, what);
    },
  });
}

interface DeferralCheck {
  checker: ts.TypeChecker;
  sourceFile: ts.SourceFile;
  /** End of the type declaration the companion follows. */
  declEnd: number;
  /** Per function binding: settled, or `"pending"` while being checked (a cycle). */
  verdicts: Map<ts.Symbol, boolean | "pending">;
  /** The same, per class member (see `isDeferredMember`). */
  memberVerdicts: Map<ts.Node, boolean | "pending">;
  /** A checker call failed and the conservative answer was assumed (see `companionAssignedBefore`). */
  checkerFailed: ScannerCheckerFailure;
}

/**
 * Some function enclosing `node` (innermost first) is deferred, with `node`
 * in the part of it that runs when it is called: its body or a parameter (a
 * default value), an instance property's initializer. A member's computed
 * name and its decorators -- and a parameter's decorators -- run when the
 * class is defined, as do static initializers and static blocks (which are
 * not functions here): those are judged by what encloses the class (review 6).
 */
function runsOnlyLater(node: ts.Node, check: DeferralCheck): boolean {
  let prev: ts.Node = node;
  let viaDecorator = false;
  for (let n: ts.Node | undefined = node.parent; n; prev = n, n = n.parent) {
    if (ts.isSourceFile(n)) break;
    if (ts.isDecorator(n)) viaDecorator = true;
    if (ts.isFunctionLike(n) || isInstancePropertyDeclaration(n)) {
      const callTime = ts.isPropertyDeclaration(n)
        ? prev === n.initializer
        : prev === (n as ts.FunctionLikeDeclaration).body ||
          (ts.isParameter(prev) && !viaDecorator);
      viaDecorator = false;
      if (callTime && isDeferredFunction(n, check)) return true;
    }
  }
  return false;
}

/**
 * `member` or its class has decorators, or one of its parameters does: a
 * decorator receives the method (or the class) at definition time and may
 * call it then (TC39 and legacy decorators alike).
 */
function decoratedAtDefinition(member: ts.Node): boolean {
  const decorated = (n: ts.Node) => ts.canHaveDecorators(n) && !!ts.getDecorators(n)?.length;
  if (decorated(member) || (member.parent && decorated(member.parent))) return true;
  return ts.isFunctionLike(member) && member.parameters.some((p) => decorated(p));
}

function isInstancePropertyDeclaration(n: ts.Node): n is ts.PropertyDeclaration {
  return ts.isPropertyDeclaration(n) && !ts.getModifiers(n)?.some(isStaticModifier);
}

/**
 * The function `fn` doesn't run before `check.declEnd`: it has a binding (see
 * `functionBinding`), and every reference to that binding above the
 * declaration is itself inside a deferred function. A reference cycle with
 * nothing else calling into it never starts, so a binding being checked
 * counts as deferred where it recurs.
 */
function isDeferredFunction(fn: ts.Node, check: DeferralCheck): boolean {
  const binding = functionBinding(fn, check.checker);
  if (!binding) return false;
  const { symbol, declaration, name } = binding;
  if (binding.isMember) return isDeferredMember(fn, binding, check);
  const verdict = check.verdicts.get(symbol);
  if (verdict === "pending") return true;
  if (verdict !== undefined) return verdict;
  check.verdicts.set(symbol, "pending");
  let deferred = true;
  const visit = (node: ts.Node): void => {
    if (!deferred || node.pos >= check.declEnd) return;
    // Its own name doesn't call it. Its own body (recursion) runs only once
    // it is called -- except a class's: a class binding's references from
    // its own static initializers, static blocks, computed names and
    // decorators run at definition time, so the class is visited like any
    // other code (references from its deferred members are judged by
    // `runsOnlyLater`, where this binding is pending).
    if (node === name) return;
    if (node === declaration) return;
    // A type annotation (`get self(): Box`) never runs.
    if (isTypeOnly(node)) return;
    if (
      ts.isIdentifier(node) &&
      node.text === symbol.name &&
      referencesSymbol(node, symbol, check)
    ) {
      if (!runsOnlyLater(node, check)) deferred = false;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(check.sourceFile, visit);
  check.verdicts.set(symbol, deferred);
  return deferred;
}

/**
 * A class member `fn` doesn't run before `check.declEnd` (review 7). Not
 * "nothing refers to the class above the declaration": a reference runs only
 * what it runs. Above the declaration, outside code that itself runs only
 * later (`runsOnlyLater`), the member runs if
 *
 * - a reference to the class (or `this` in its static initializers and
 *   blocks, which is the class) runs it (`classReferenceRuns`): `new C()` runs
 *   the constructor and instance initializers, an access to the member
 *   through the class or a new instance runs it, and so does handing the
 *   class or an instance to code that could call it without naming either;
 * - or a reference to the member itself (`x.same`, `this.same` in the
 *   constructor), resolved through the checker by declaration -- it may be
 *   called.
 *
 * `C.name` and `static shared = new C()` (the instance kept in the class's
 * own static, reachable only through the class) run no method. What another
 * member runs once IT runs follows from the same rule: references inside its
 * body are judged by whether it is deferred. A member that it, its class or a
 * parameter is decorated is never deferred (the decorator may call it), and
 * one with a name this can't follow (a computed name) is deferred only when
 * nothing above the declaration refers to the class at definition time.
 */
function isDeferredMember(
  fn: ts.Node,
  binding: { symbol: ts.Symbol; name: ts.Identifier },
  check: DeferralCheck
): boolean {
  if (decoratedAtDefinition(fn)) return false;
  const verdict = check.memberVerdicts.get(fn);
  if (verdict === "pending") return true;
  if (verdict !== undefined) return verdict;
  check.memberVerdicts.set(fn, "pending");
  const cls = fn.parent as ts.ClassLikeDeclaration;
  const nameNode = (fn as ts.ClassElement).name;
  const memberName =
    nameNode &&
    (ts.isIdentifier(nameNode) ||
      ts.isPrivateIdentifier(nameNode) ||
      ts.isStringLiteral(nameNode) ||
      ts.isNumericLiteral(nameNode))
      ? nameNode.text
      : undefined;
  const followable = memberName !== undefined || ts.isConstructorDeclaration(fn);
  const { symbol } = binding;
  let deferred = true;
  const visit = (node: ts.Node): void => {
    if (!deferred || node.pos >= check.declEnd) return;
    if (node === binding.name || node === nameNode) return;
    if (isTypeOnly(node)) return;
    const classRef =
      (ts.isIdentifier(node) &&
        node.text === symbol.name &&
        referencesSymbol(node, symbol, check)) ||
      (node.kind === ts.SyntaxKind.ThisKeyword && isStaticThisOf(node, cls));
    if (classRef) {
      if (
        !runsOnlyLater(node, check) &&
        (!followable || classReferenceRuns(node as ts.Expression, fn, cls, check))
      ) {
        deferred = false;
      }
      return;
    }
    if (
      memberName !== undefined &&
      (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) &&
      node.text === memberName &&
      resolvesTo(node, fn, check) &&
      !runsOnlyLater(node, check)
    ) {
      deferred = false;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(check.sourceFile, visit);
  check.memberVerdicts.set(fn, deferred);
  return deferred;
}

/** Does `id` (a member name) resolve to a symbol declared by `decl`? (Union members list every constituent's.) */
function resolvesTo(id: ts.Node, decl: ts.Node, check: DeferralCheck): boolean {
  if (isSyntheticNode(id)) return false;
  let sym: ts.Symbol | undefined;
  try {
    sym = ts.isShorthandPropertyAssignment(id.parent)
      ? check.checker.getShorthandAssignmentValueSymbol(id.parent)
      : check.checker.getSymbolAtLocation(id);
  } catch (error) {
    // Can't tell: assume it does (never defers wrongly) — and say so.
    check.checkerFailed(id, error, "resolving a member reference (assumed it may run first)");
    return true;
  }
  return !!sym?.declarations?.includes(decl as ts.Declaration);
}

/** `this` in a static initializer or static block of `cls` (through arrows): the class itself. */
function isStaticThisOf(node: ts.Node, cls: ts.ClassLikeDeclaration): boolean {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isArrowFunction(n)) continue;
    if (ts.isClassStaticBlockDeclaration(n)) return n.parent === cls;
    if (ts.isPropertyDeclaration(n) && ts.getModifiers(n)?.some(isStaticModifier)) {
      return n.parent === cls;
    }
    if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isSourceFile(n)) return false;
  }
  return false;
}

/**
 * Does `ref` -- a reference to `cls` evaluated at definition time -- run the
 * member `fn`? `new C(...)` runs the constructor and instance initializers.
 * Then, along the chain of accesses and calls on the result, accessing `fn`
 * (resolved through the checker by declaration) runs it; an access the
 * checker can't resolve, or an element access, might. At the end of the
 * chain, a value that could expose the class or an instance (not a
 * primitive) running nowhere visible -- passed to a function, returned,
 * stored anywhere but the class's own static fields -- might reach code that
 * calls `fn` without naming the class, so it counts as running it.
 */
function classReferenceRuns(
  ref: ts.Expression,
  fn: ts.Node,
  cls: ts.ClassLikeDeclaration,
  check: DeferralCheck
): boolean {
  let cur: ts.Expression = ref;
  if (ts.isNewExpression(cur.parent) && cur.parent.expression === cur) {
    if (ts.isConstructorDeclaration(fn) || isInstancePropertyDeclaration(fn)) return true;
    cur = cur.parent;
  }
  for (;;) {
    const p = cur.parent;
    if (
      (ts.isParenthesizedExpression(p) ||
        ts.isAsExpression(p) ||
        ts.isSatisfiesExpression(p) ||
        ts.isNonNullExpression(p) ||
        ts.isTypeAssertionExpression(p)) &&
      p.expression === cur
    ) {
      cur = p;
      continue;
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === cur) {
      if (resolvesTo(p.name, fn, check)) return true;
      let sym: ts.Symbol | undefined;
      try {
        sym = check.checker.getSymbolAtLocation(p.name);
      } catch (error) {
        check.checkerFailed(p.name, error, "resolving a member access (assumed it may run first)");
        return true;
      }
      if (!sym?.declarations?.length) return true;
      cur = p;
      continue;
    }
    if (ts.isElementAccessExpression(p) && p.expression === cur) return true;
    if (ts.isCallExpression(p) && p.expression === cur) {
      cur = p;
      continue;
    }
    break;
  }
  return exposesValue(cur, cls, check);
}

/** See `classReferenceRuns`: could the value of `e` reach code that calls a member? */
function exposesValue(
  e: ts.Expression,
  cls: ts.ClassLikeDeclaration,
  check: DeferralCheck
): boolean {
  const p = e.parent;
  if (ts.isExpressionStatement(p) || ts.isVoidExpression(p) || ts.isTypeOfExpression(p)) {
    return false;
  }
  if (
    ts.isPropertyDeclaration(p) &&
    p.initializer === e &&
    p.parent === cls &&
    ts.getModifiers(p)?.some(isStaticModifier)
  ) {
    return false; // kept in the class's own static: used only through the class
  }
  if (isSyntheticNode(e)) return true;
  let type: ts.Type;
  try {
    type = check.checker.getTypeAtLocation(e);
  } catch (error) {
    check.checkerFailed(e, error, "typing a class reference (assumed it may run first)");
    return true;
  }
  const PRIMITIVE =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.Void |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Never;
  const parts = type.isUnion() ? type.types : [type];
  return !parts.every((t) => (t.flags & PRIMITIVE) !== 0);
}

/** A type position (or declaration) -- erased, so nothing in it runs. A class's `extends` expression does. */
function isTypeOnly(node: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
  if (!ts.isTypeNode(node)) return false;
  return !(
    ts.isExpressionWithTypeArguments(node) &&
    ts.isHeritageClause(node.parent) &&
    node.parent.token === ts.SyntaxKind.ExtendsKeyword &&
    ts.isClassLike(node.parent.parent)
  );
}

function referencesSymbol(id: ts.Identifier, symbol: ts.Symbol, check: DeferralCheck): boolean {
  if (ts.isExportSpecifier(id.parent)) return false;
  const sym = ts.isShorthandPropertyAssignment(id.parent)
    ? check.checker.getShorthandAssignmentValueSymbol(id.parent)
    : check.checker.getSymbolAtLocation(id);
  return sym === symbol;
}

/**
 * The name a function runs through, and the declaration that binds it: a
 * named function declaration; a function or arrow that initializes a
 * variable (`const f = () => ...`); or a member (method, accessor,
 * constructor, instance property) of a class that is declared, or bound to a
 * variable, by name -- it runs once the class is used. Anything else (an
 * argument, an IIFE, an object literal's method) has none: it may run at once.
 */
function functionBinding(
  fn: ts.Node,
  checker: ts.TypeChecker
): { symbol: ts.Symbol; declaration: ts.Node; name: ts.Identifier; isMember: boolean } | undefined {
  const named = (name: ts.Node | undefined, declaration: ts.Node, isMember = false) => {
    const symbol = name && ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
    return symbol && name && ts.isIdentifier(name)
      ? { symbol, declaration, name, isMember }
      : undefined;
  };
  if (ts.isFunctionDeclaration(fn)) return named(fn.name, fn);
  if (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) {
    let p: ts.Node = fn.parent;
    while (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) {
      p = p.parent;
    }
    return ts.isVariableDeclaration(p) && p.initializer && skipParens(p.initializer) === fn
      ? named(p.name, p)
      : undefined;
  }
  const isMember =
    ts.isMethodDeclaration(fn) ||
    ts.isGetAccessorDeclaration(fn) ||
    ts.isSetAccessorDeclaration(fn) ||
    ts.isConstructorDeclaration(fn) ||
    isInstancePropertyDeclaration(fn);
  if (!isMember) return undefined;
  const cls = fn.parent;
  if (ts.isClassDeclaration(cls)) return named(cls.name, cls, true);
  if (ts.isClassExpression(cls) && ts.isVariableDeclaration(cls.parent)) {
    return named(cls.parent.name, cls.parent, true);
  }
  return undefined;
}

function skipParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) {
    e = e.expression;
  }
  return e;
}

function isStaticModifier(m: ts.ModifierLike): boolean {
  return m.kind === ts.SyntaxKind.StaticKeyword;
}

function resolveFromImports(
  ctx: MacroContext,
  ref: TypeclassRef,
  forType: ts.Type,
  forTypeString: string,
  scanner: InstanceScanner,
  identityOnly: boolean,
  match: InstanceMatch
): ResolutionResult {
  const typeChecker = ctx.typeChecker;
  const importMap = getImportMap(ctx);

  // Stage 2: Explicit imports — instances imported by name
  const explicitMatches: ResolvedInstance[] = [];
  // Stage 3: Module-level scan — instances found in imported modules
  const moduleMatches: ResolvedInstance[] = [];

  for (const entry of importMap) {
    const moduleSourceFile = ctx.program.getSourceFile(entry.resolvedPath);
    if (!moduleSourceFile) continue;

    const moduleSymbol = typeChecker.getSymbolAtLocation(moduleSourceFile);
    if (!moduleSymbol) continue;

    const scanned = dropFailedDerivations(
      ctx,
      scanner.scanModule(
        typeChecker,
        moduleSymbol,
        entry.resolvedPath,
        ctx.program,
        scanWarnings(ctx)
      )
    );
    const allMatches = filterMatches(
      typeChecker,
      scanned,
      ref,
      forType,
      forTypeString,
      entry.resolvedPath,
      "module-scan",
      scanWarnings(ctx),
      entry.specifier,
      identityOnly,
      match
    );

    for (const match of allMatches) {
      // A companion (`Point.Eq`) is imported through its type's binding
      // (`import { Point as P }` → `P.Eq`).
      const dot = match.exportName.indexOf(".");
      const importedName = dot === -1 ? match.exportName : match.exportName.slice(0, dot);
      const binding = entry.namedImports.find((b) => b.exportName === importedName);
      if (binding) {
        explicitMatches.push({
          ...match,
          source: "explicit-import",
          localName: binding.localName + (dot === -1 ? "" : match.exportName.slice(dot)),
          typeOnlyImport: binding.typeOnly,
        });
      } else {
        moduleMatches.push(match);
      }
    }
  }

  // Stage 2 result
  const explicitResult = pickResult(explicitMatches, ref.name, forType);
  if (explicitResult) return explicitResult;

  // Stage 3 result
  return pickResult(moduleMatches, ref.name, forType);
}

/** An instance of a file's scope, with what says that it is one. */
export interface ScopeInstance extends ResolvedInstance {
  readonly detectedVia: ScannedInstance["detectedVia"];
}

/** {@link instancesInScope} without the companions of this pass, per program, file and typeclass. */
const scopeInstances = new WeakMap<ts.Program, Map<string, ScopeInstance[]>>();

/**
 * Every instance of `tc` that {@link resolveInstance} searches in `ctx`'s
 * file, whatever its type: the file's own, those it imports, by name or with
 * something else, and the companions that this pass has generated so far.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): the live
 * same-pass table is read at each call. Only what the sources declare is
 * cached. A `derived<...>()` whose derivation fails is still in the list:
 * see {@link isWorkingInstance}.
 */
export function instancesInScope(
  ctx: MacroContext,
  tc: TypeclassArg,
  scanner: InstanceScanner = defaultScanner
): readonly ScopeInstance[] {
  const ref = typeclassRefOf(tc);
  const { typeChecker, sourceFile, program } = ctx;
  const read = (
    scanned: readonly ScannedInstance[],
    source: ResolutionSource,
    entry?: ImportMapEntry
  ): ScopeInstance[] =>
    scanned.flatMap((inst) => {
      if (!inst.forType || !isSameTypeclass(inst, ref)) return [];
      const [imported, ...members] = inst.exportName.split(".");
      const bindings = entry ? [...entry.namedImports, entry.defaultImport] : [];
      const binding = bindings.find((b) => b?.exportName === imported);
      return {
        kind: "resolved",
        typeclassName: ref.name,
        forType: inst.forType,
        forTypeString: inst.forTypeString,
        exportName: inst.exportName,
        sourceModule: inst.sourceModule,
        source: binding ? "explicit-import" : source,
        importSpecifier: entry?.specifier,
        localName: binding && [binding.localName, ...members].join("."),
        typeOnlyImport: binding?.typeOnly,
        declaredFor: inst.forType,
        origin: inst.origin,
        detectedVia: inst.detectedVia,
      };
    });
  const byFile = getOrCreateWeak(scopeInstances, program, () => new Map());
  const key = `${sourceFile.fileName}\0${typeclassCacheKey(ref)}`;
  let declared = byFile.get(key);
  if (!declared) {
    declared = read(
      scanner.scanLocalFile(typeChecker, sourceFile, program, scanWarnings(ctx)),
      "local-scope"
    );
    for (const entry of getImportMap(ctx)) {
      const file = program.getSourceFile(entry.resolvedPath);
      const module = file && typeChecker.getSymbolAtLocation(file);
      if (!module) continue;
      const path = entry.resolvedPath;
      const scanned = scanner.scanModule(typeChecker, module, path, program, scanWarnings(ctx));
      declared.push(...read(scanned, "module-scan", entry));
    }
    byFile.set(key, declared);
  }
  const made = scanner.getSynthesized(program, sourceFile.fileName);
  return made.length > 0 ? [...declared, ...read(made, "local-scope")] : declared;
}

/** Not a `derived<...>()` constant whose derivation failed. */
export function isWorkingInstance(ctx: MacroContext, instance: ScopeInstance): boolean {
  const { detectedVia, origin } = instance;
  if (detectedVia !== "derived-call" || !origin || !ts.isVariableDeclaration(origin)) return true;
  return getDerivedCallCheck()?.(ctx, origin) ?? true;
}

// ============================================================================
// The typeclass's own package (implicit scope of the typeclass)
// ============================================================================

/**
 * Where a typeclass's own instances are, when the file reaches the typeclass
 * through another module: `import type { Ord } from "typesugar"` names
 * `@typesugar/std`'s `Ord`, whose instances (`ordNumber`, ...) are exported
 * by `@typesugar/std`, which the file doesn't import, so the import scan
 * never sees them. Like Scala's implicit scope, which includes the
 * typeclass's companion, the package that declares the typeclass is searched
 * as if the file imported it: its entry, resolved FROM THIS FILE (so an
 * emitted import of it resolves the same way), scanned like an imported
 * module. Tried after the file's own scope and imports.
 *
 * `homePackage` names that package even when it can't be searched from here
 * (not resolvable from this file, or not in the program), for the help text.
 */
export function resolveFromTypeclassHome(
  ctx: MacroContext,
  typeclass: ts.Symbol,
  tc: TypeclassArg,
  forType: ts.Type,
  scanner: InstanceScanner = defaultScanner,
  match: InstanceMatch = "one-type"
): { result: ResolutionResult; homePackage?: string } {
  // The home's instances are of exactly this typeclass (by identity).
  const ref: TypeclassRef = { name: typeclassRefOf(tc).name, symbol: typeclass };
  const tcName = ref.name;
  const decl = typeclass.declarations?.[0];
  if (!decl) return { result: undefined };
  const declFile = decl.getSourceFile();
  if (declFile === ctx.sourceFile) return { result: undefined };
  const homePackage = packageNameOfSourceFile(declFile);
  if (!homePackage) return { result: undefined };
  // Resolved from this file through the program's own host (so an emitted
  // import of it resolves the same way, in a virtual host too).
  const entry = resolveModuleInProgram(ctx.program, homePackage, ctx.sourceFile);
  if (!entry || entry === ctx.sourceFile) return { result: undefined, homePackage };
  // The entry's top-level exports were already searched when the file
  // imports the package itself (`import type { Pretty } from "ns-lib"`);
  // its namespace re-exports never were.
  const imported = getImportMap(ctx).some((e) => e.resolvedPath === entry.fileName);
  const checker = ctx.typeChecker;
  const moduleSymbol = checker.getSymbolAtLocation(entry);
  if (!moduleSymbol) return { result: undefined, homePackage };
  // The entry's exports, then (only if none matches) the instances it exports
  // inside a namespace re-export: a package may export its instances only as
  // `TC.prettyNumber` (`export * as TC from "./instances"`).
  let scanned = imported
    ? []
    : scanner.scanModule(checker, moduleSymbol, entry.fileName, ctx.program, scanWarnings(ctx));
  if (
    !scanned.some(
      (i) =>
        isSameTypeclass(i, ref) &&
        isTypeMatch(checker, forType, i.forType, scanWarnings(ctx), match)
    )
  ) {
    try {
      scanned = scanner.scanNamespaceReexports(
        checker,
        moduleSymbol,
        entry.fileName,
        ctx.program,
        scanWarnings(ctx)
      );
    } catch (e) {
      ctx.reportWarning(
        ctx.sourceFile,
        `typesugar could not search ${homePackage}'s namespace exports for a ${tcName} ` +
          `instance (${e instanceof Error ? e.message : String(e)}); they were skipped.`
      );
    }
  }
  const matches = filterMatches(
    checker,
    scanned,
    ref,
    forType,
    checker.typeToString(forType),
    entry.fileName,
    "module-scan",
    scanWarnings(ctx),
    homePackage,
    false,
    match
  );
  return { result: pickResult(matches, tcName, forType), homePackage };
}

/** An instance a typesugar package exports: what to import, and from where. */
export interface ShippedInstance {
  name: string;
  module: string;
}

/**
 * The packages to search for an instance of `tc` to suggest: the typeclass's
 * own, and the `@typesugar` packages in the program, each only when it resolves
 * from this file.
 */
function shippingPackages(
  ctx: MacroContext,
  tc: TypeclassRef
): Array<{ module: string; entry: ts.SourceFile; symbol: ts.Symbol }> {
  const packages = new Set<string>();
  const declFile = tc.symbol && declaringFiles(tc.symbol)[0];
  const home = declFile && packageNameOfSourceFile(declFile);
  if (home) packages.add(home);
  for (const sf of ctx.program.getSourceFiles()) {
    const name = sf === ctx.sourceFile ? undefined : packageNameOfSourceFile(sf);
    if (name?.startsWith("@typesugar/")) packages.add(name);
  }
  return [...packages].flatMap((module) => {
    const entry = resolveModuleInProgram(ctx.program, module, ctx.sourceFile);
    const symbol = entry && entry !== ctx.sourceFile && ctx.typeChecker.getSymbolAtLocation(entry);
    return entry && symbol ? [{ module, entry, symbol }] : [];
  });
}

/** A function that makes an instance for a container type from its parts' instances. */
export interface ShippedInstanceFunction extends ShippedInstance {
  /** The types whose instances it takes, in order: `string` for `eqSet` and `Set<string>`. */
  parts: ts.Type[];
}

/**
 * The function an installed package exports that makes an instance of `tc` for
 * `forType` from the instances of its type arguments, for a diagnostic to name:
 * `eqSet<A>(E: Eq<A>): Eq<Set<A>>` for `Eq<Set<string>>`. Typeclass and
 * container are compared by symbol, as in {@link findShippedInstance}, and each
 * parameter must be the instance for one of the function's type parameters.
 * Undefined when none, or more than one, fits.
 *
 * It only words a suggestion: typesugar doesn't call such a function by itself.
 */
export function findShippedInstanceFunction(
  ctx: MacroContext,
  tc: TypeclassArg,
  forType: ts.Type
): ShippedInstanceFunction | undefined {
  const ref = typeclassRefOf(tc);
  const checker = ctx.typeChecker;
  /** `A` of `Eq<A>`, when `type` is this typeclass's. */
  const instanceOf = (type: ts.Type): ts.Type | undefined => {
    const symbol = followTypeclassSymbol(checker, type.aliasSymbol ?? type.symbol);
    const args = type.aliasTypeArguments ?? typeArgumentsOf(checker, type);
    return symbol && args.length === 1 && sameTypeclassRef({ name: symbol.name, symbol }, ref)
      ? args[0]
      : undefined;
  };
  const partsOf = (fn: ts.Type): ts.Type[] | undefined => {
    const [signature, ...others] = fn.getCallSignatures();
    if (!signature?.typeParameters || others.length > 0) return undefined;
    const made = instanceOf(signature.getReturnType());
    if (!made) return undefined;
    // `type Ids = Set<string>` has a name of its own: compare what it stands for.
    const renamed = !!forType.aliasSymbol && !forType.aliasTypeArguments && !made.aliasSymbol;
    const same = renamed
      ? !!forType.symbol && forType.symbol === made.symbol
      : isSameTypeIdentity(checker, forType, made);
    if (!same) return undefined;
    const names = made.aliasTypeArguments ?? typeArgumentsOf(checker, made);
    const args = forType.aliasTypeArguments ?? typeArgumentsOf(checker, forType);
    const parts = signature.parameters.map((p) => {
      const taken = instanceOf(checker.getTypeOfSymbol(p));
      return taken && args[names.indexOf(taken)];
    });
    return parts.length > 0 && parts.every((t): t is ts.Type => t !== undefined)
      ? parts
      : undefined;
  };
  const found = new Map<ts.Symbol, ShippedInstanceFunction>();
  for (const { module, symbol } of shippingPackages(ctx, ref)) {
    for (const exported of checker.getExportsOfModule(symbol)) {
      const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!(target.flags & ts.SymbolFlags.Function) || found.has(target)) continue;
      const parts = partsOf(checker.getTypeOfSymbol(target));
      if (parts) found.set(target, { name: exported.name, module, parts });
    }
  }
  return found.size === 1 ? found.values().next().value : undefined;
}

function typeArgumentsOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  return (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];
}

/**
 * The instance of `tc` for `forType` that an installed package exports and
 * this file does not import (`eqDate` of `@typesugar/std` for `Eq<Date>`), for
 * a diagnostic to name. Searched: the typeclass's own package, and the
 * `@typesugar` packages in the program, each only when it resolves from this
 * file. The instance's type is compared by identity (its symbol), so one that
 * merely accepts the type is not suggested. Undefined when none, or more than
 * one, fits.
 */
export function findShippedInstance(
  ctx: MacroContext,
  tc: TypeclassArg,
  forType: ts.Type,
  scanner: InstanceScanner = defaultScanner
): ShippedInstance | undefined {
  const ref = typeclassRefOf(tc);
  const checker = ctx.typeChecker;
  const found = new Map<ts.Node | string, ShippedInstance>();
  for (const { module, entry, symbol } of shippingPackages(ctx, ref)) {
    const matches = filterMatches(
      checker,
      scanner.scanModule(checker, symbol, entry.fileName, ctx.program, scanWarnings(ctx)),
      ref,
      forType,
      checker.typeToString(forType),
      entry.fileName,
      "module-scan",
      scanWarnings(ctx),
      module,
      true
    );
    const picked = pickResult(matches, ref.name, forType);
    if (picked?.kind === "ambiguous") return undefined;
    // `Point.Eq` is a companion: the type is what the file imports, not this.
    if (!picked || picked.exportName.includes(".")) continue;
    // One instance a second package re-exports is still one.
    const key = picked.origin ?? `${module} ${picked.exportName}`;
    if (!found.has(key)) found.set(key, { name: picked.exportName, module });
  }
  return found.size === 1 ? found.values().next().value : undefined;
}

// ============================================================================
// Helpers
// ============================================================================

function filterMatches(
  typeChecker: ts.TypeChecker,
  scanned: ScannedInstance[],
  ref: TypeclassRef,
  forType: ts.Type,
  forTypeString: string,
  sourceModule: string,
  source: ResolutionSource,
  onFailure: ScannerCheckerFailure,
  importSpecifier?: string,
  identityOnly = false,
  match: InstanceMatch = "one-type"
): ResolvedInstance[] {
  const results: ResolvedInstance[] = [];

  for (const inst of scanned) {
    if (!isSameTypeclass(inst, ref)) continue;

    // `identityOnly`: only an instance declared for this very type (by
    // symbol), not one that serves it as well.
    const sameTypeIdentity = isSameTypeIdentity(typeChecker, forType, inst.forType);
    if (identityOnly && !sameTypeIdentity) continue;
    if (!isTypeMatch(typeChecker, forType, inst.forType, onFailure, match)) continue;

    results.push({
      kind: "resolved",
      typeclassName: ref.name,
      forType,
      forTypeString,
      exportName: inst.exportName,
      sourceModule,
      source,
      importSpecifier,
      sameTypeIdentity,
      declaredFor: inst.forType,
      origin: inst.origin,
    });
  }

  return results;
}

/**
 * The in-scope instance of `tc` applied to the `wanted` arguments. For a
 * typeclass with one type parameter, only among the instances {@link
 * resolveInstance} can't compare: the scanner has no type for a tag that is
 * more than a name. `ambiguous` (reported) when two fit equally well.
 *
 * One whose arguments are the wanted types is preferred to one that only
 * serves for them ({@link instanceArgumentFits}). `unread` are the instances
 * that would need a type annotation to be compared. `target` is the type of
 * the parameter to fill.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): through
 * {@link findScannedInScope}, which reads the live same-pass table too.
 */
export function findInstanceForArguments(
  ctx: MacroContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  at: ts.Node,
  target?: ts.Type
): {
  found?: { readonly name: string; reference(): ts.Expression };
  ambiguous?: true;
  unread: readonly ScannedInstance[];
} {
  const checker = ctx.typeChecker;
  const unread = new Set<ScannedInstance>();
  const readers = new Map<ScannedInstance, InstanceArguments | undefined>();
  const argumentsOf = (inst: ScannedInstance): InstanceArguments | undefined => {
    if (!readers.has(inst)) {
      readers.set(inst, instanceArguments(checker, tc, inst, wanted.length, target));
    }
    return readers.get(inst);
  };
  const find = (types: readonly WantedArgument[], exact: boolean) => {
    const hit = findScannedInScope(ctx, (inst) => {
      if (!isSameTypeclass(inst, tc) || (inst.forType && types.length === 1)) return false;
      const own = argumentsOf(inst);
      if (!own) return false;
      const fits = (type: WantedArgument, i: number) =>
        instanceArgumentFits(checker, own.read[i], () => own.uses()[i], type, {
          exact,
          first: i === 0,
        });
      const missing = types.flatMap((type, i) => (fits(type, i) ? [] : [i]));
      // Its members could be this type's, but only its tag says whether they are.
      const maybe = (i: number) =>
        own.read[i].length === 0 &&
        own.uses()[i]?.seen.every(({ type: use }) => {
          const { type } = types[i];
          return (
            !use ||
            !type ||
            checker.isTypeAssignableTo(type, use) ||
            checker.isTypeAssignableTo(use, type)
          );
        });
      if (missing.every(maybe)) unread.add(inst);
      return missing.length === 0;
    });
    // Another module's non-exported instances can't be named from here.
    const { exported } = (isAmbiguous(hit) ? hit.ambiguous[0] : hit) ?? {};
    return exported === false ? undefined : hit;
  };
  // A literal argument infers a literal type, which instances rarely name. An
  // open type is not widened: an instance for "b" doesn't give an "a".
  const widened = wanted.map(({ type, by }) => ({
    type: type && by !== "nothing" ? checker.getBaseTypeOfLiteralType(type) : type,
    by,
  }));
  const hit = find(wanted, true) ?? find(widened, true) ?? find(widened, false);
  if (!hit) return { unread: [...unread] };
  if (isAmbiguous(hit)) {
    const names = wanted.map((t) => (t.type ? checker.typeToString(t.type) : "unknown"));
    reportAmbiguousScopeHits(ctx, at, tc.name, names.join(", "), hit.ambiguous);
    return { ambiguous: true, unread: [] };
  }
  const { exportName } = hit.instance;
  const reference = () =>
    hit.specifier
      ? buildImportedReference(ctx, exportName, hit.specifier)
      : buildModuleReferenceAt(ctx, exportName, at);
  return { found: { name: exportName, reference }, unread: [] };
}

/** What is known of the types an instance's typeclass is applied to. */
interface InstanceArguments {
  /** For each argument, the types that the tag and the annotation give. */
  readonly read: readonly (readonly ts.Type[])[];
  /** For each argument, how the instance's members use it ({@link typeParameterUses}). */
  uses(): readonly TypeParameterUses[];
}

/** Undefined for an instance of a typeclass with another number of type parameters. */
function instanceArguments(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { forType, tagArguments, origin }: ScannedInstance,
  count: number,
  target: ts.Type | undefined
): InstanceArguments | undefined {
  const value = origin && !isSyntheticNode(origin) ? checker.getTypeAtLocation(origin) : undefined;
  const annotated = value ? typeclassArguments(checker, value, tc) : [];
  const written = tagArguments ?? (forType ? [forType] : undefined);
  if (!written) return undefined;
  const all =
    annotated.length === count && written.length < count
      ? written
      : withDefaultArguments(checker, tc, written, count);
  if (!all) return undefined;
  let uses: readonly TypeParameterUses[] | undefined;
  return {
    read: Array.from({ length: count }, (_, i) =>
      [all[i], annotated[i]].filter((t): t is ts.Type => t !== undefined)
    ),
    uses: () => (uses ??= typeParameterUses(checker, tc, value, target)),
  };
}

/**
 * Do the second and later type arguments of `resolved`, which was found by its
 * first, serve for `rest`? Yes when its declaration doesn't give them.
 */
export function restArgumentsFit(
  ctx: Pick<MacroContext, "typeChecker">,
  tc: TypeclassRef,
  { origin }: ResolvedInstance,
  rest: readonly WantedArgument[],
  target: ts.Type | undefined
): boolean {
  const checker = ctx.typeChecker;
  if (rest.length === 0 || !origin || isSyntheticNode(origin)) return true;
  const value = checker.getTypeAtLocation(origin);
  const [, ...own] = typeclassArguments(checker, value, tc);
  const uses = () => typeParameterUses(checker, tc, value, target);
  return own.every(
    (type, i) =>
      !rest[i] ||
      instanceArgumentFits(checker, [type], () => uses()[i + 1], rest[i], {
        exact: false,
        first: false,
      })
  );
}

/**
 * Build the expression a macro should emit to reference a resolved instance
 * from `ctx.sourceFile`:
 *
 * - local-scope hit → the declaration's own name (dotted companion paths such
 *   as a synthesized `Point.Eq` become a property-access chain);
 * - explicit value import → the LOCAL binding name (`import { showPoint as sp }`
 *   → `sp`), never the module's export name, which isn't bound in this file;
 * - module-scan hit (instance found in an imported module but not imported
 *   by name), or an `import type`-only binding → `ctx.ensureImport(exportName,
 *   importSpecifier)`, which injects the import (aliased if the name clashes).
 */
export function buildInstanceReference(
  ctx: Pick<MacroContext, "factory" | "ensureImport">,
  resolved: ResolvedInstance
): ts.Expression {
  const f = ctx.factory;
  if (resolved.source === "explicit-import" && resolved.localName && !resolved.typeOnlyImport) {
    return buildDottedReference(f, resolved.localName);
  }
  if (resolved.source !== "local-scope" && resolved.importSpecifier) {
    return buildImportedReference(ctx, resolved.exportName, resolved.importSpecifier);
  }
  return buildDottedReference(f, resolved.exportName);
}

/**
 * {@link buildInstanceReference} for a reference emitted at `at` (a call
 * site): hygienic against a parameter or local of the same name there. The
 * instance was resolved to a binding of this file's module scope (a
 * same-file declaration or an import); the emitted name must mean that
 * binding at `at`, so when a local shadows it the reference is a protected
 * alias instead ({@link MacroContext.referenceModuleBinding}): an aliased
 * re-import for an imported instance, a module-level alias const for a
 * same-file one. A dictionary bound in scope at `at` ({@link
 * ResolvedInstance.binding}) is named as is: it was found in that scope.
 */
export function buildInstanceReferenceAt(
  ctx: MacroContext,
  resolved: ResolvedInstance,
  at: ts.Node
): ts.Expression {
  if (resolved.binding) return buildDottedReference(ctx.factory, resolved.exportName);
  const moduleName =
    resolved.source === "explicit-import" && resolved.localName && !resolved.typeOnlyImport
      ? resolved.localName
      : resolved.source === "local-scope"
        ? resolved.exportName
        : undefined;
  if (moduleName === undefined) return buildInstanceReference(ctx, resolved);
  return buildModuleReferenceAt(ctx, moduleName, at);
}

/**
 * A reference at `at` to `name` (`"Point.Eq"` for a companion path) bound in
 * this file's module scope, hygienic as {@link buildInstanceReferenceAt}. A
 * base the module scope binds no value for (a companion the pass is still
 * synthesizing) is named as written.
 */
export function buildModuleReferenceAt(
  ctx: MacroContext,
  name: string,
  at: ts.Node
): ts.Expression {
  const [base, ...rest] = name.split(".");
  let expr: ts.Expression =
    ctx.referenceModuleBinding(base, at) ?? ctx.factory.createIdentifier(base);
  for (const part of rest) expr = ctx.factory.createPropertyAccessExpression(expr, part);
  return expr;
}

/**
 * A reference to `exportName` of the module `specifier`, importing it (via
 * `ctx.ensureImport`, aliased if the name is taken). A companion path
 * (`"Point.Eq"`) imports its first segment and reads the rest from it.
 */
export function buildImportedReference(
  ctx: Pick<MacroContext, "factory" | "ensureImport">,
  exportName: string,
  specifier: string
): ts.Expression {
  const [base, ...rest] = exportName.split(".");
  let expr: ts.Expression = ctx.ensureImport(base, specifier);
  for (const part of rest) expr = ctx.factory.createPropertyAccessExpression(expr, part);
  return expr;
}

/** `"Point.Eq"` → `Point.Eq` property access; a plain name → identifier. */
export function buildDottedReference(factory: ts.NodeFactory, name: string): ts.Expression {
  const parts = name.split(".");
  let expr: ts.Expression = factory.createIdentifier(parts[0]);
  for (let i = 1; i < parts.length; i++) {
    expr = factory.createPropertyAccessExpression(expr, parts[i]);
  }
  return expr;
}

/**
 * Name-based lookup that also reports WHERE the instance
 * lives: `modulePath` is the resolved file path for an imported instance, or
 * undefined when it was found in the local file. Source-based specialization
 * uses this to walk from a companion path (`Point.Numeric`) back to the
 * generating instance declaration (PEP-053 Wave 2 gap 6) — the underlying
 * instance need not itself be exported for the companion path to be valid,
 * ordinary TypeScript, and {@link findScannedInScope} treats non-exported
 * imported-module instances as in scope unconditionally.
 */
export function findInstanceInScopeByName(
  ctx: MacroContext,
  tc: TypeclassArg,
  typeName: string,
  scanner: InstanceScanner = defaultScanner
): { exportName: string; modulePath?: string } | undefined {
  const ref = typeclassRefOf(tc);
  const tcName = ref.name;
  const match = (inst: ScannedInstance): boolean =>
    isSameTypeclass(inst, ref) &&
    // Not `Eq<A.Point>`: that isn't the `Point` whose companion a path names.
    typeNameParts(inst.forTypeString).join(".") === typeName;
  const hit = findScannedInScope(ctx, match, scanner);
  // Two in-scope instances: none is meant more than the other.
  if (!hit || isAmbiguous(hit)) return undefined;
  return { exportName: hit.instance.exportName, modulePath: hit.modulePath };
}

/** The name a type string starts with, in its parts: `Std` and `Ord` for `Std.Ord<number>`. */
function typeNameParts(s: string): string[] {
  const m = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*/.exec(s.trim());
  return m ? m[0].split(".") : [s.trim()];
}

/** The name a type string starts with, without a qualifier: `Ord` for `Ord<number>` and `Std.Ord`. */
function baseTypeName(s: string): string {
  return typeNameParts(s).at(-1)!;
}

/**
 * Shared scope walk for the name-based lookups: local file (incl.
 * non-exported `@impl` values) first, then every imported module (re-exports
 * followed by the scanner), then the non-exported top-level declarations of
 * imported modules that export no match. Returns the one instance satisfying
 * `match` at the first stage that has any, or `{ ambiguous }` when that stage has two distinct
 * ones: the same rule as `resolveInstance` (local beats imported; two
 * imports are ambiguous, never "first import wins").
 *
 * Non-exported visibility: a value need not be exported for a reference to
 * it to be ordinary, valid TypeScript — `export const Point = { Numeric:
 * numericPoint }` makes `Point.Numeric` reachable from any importer whether
 * or not `numericPoint` itself is exported (PEP-053 Wave 2 gap 6). A bare
 * reference to one from here would not be bound, so a caller never emits it.
 */
function findScannedInScope(
  ctx: MacroContext,
  match: (inst: ScannedInstance) => boolean,
  scanner: InstanceScanner = defaultScanner
): ScopeHit | { ambiguous: ScopeHit[] } | undefined {
  // A `derived<TC<T>>()` const whose derivation failed is the un-expanded
  // stub, not an instance: dropped here exactly as resolveInstance drops it
  // (dropFailedDerivations, which reads the live per-program outcome
  // registry the `derived` macro writes), so every consumer of this walk
  // (companion-path extraction, do-notation) agrees with the type-based
  // resolver.
  const live = (scanned: readonly ScannedInstance[]): ScannedInstance[] =>
    dropFailedDerivations(ctx, scanned.filter(match));
  // Local file (includes non-exported @impl values). Also check
  // instances synthesized during THIS transform pass (e.g. a `@derive(Eq)`
  // companion) — invisible to the scan above, since that reads the
  // pre-transform source text and the companion doesn't exist there yet.
  // See "same-pass state visibility" in CLAUDE.md: a scan of
  // sourceFile.statements is fixed at pass start and can never see what the
  // pass itself is in the middle of generating.
  const local = scanner.scanLocalFile(
    ctx.typeChecker,
    ctx.sourceFile,
    ctx.program,
    scanWarnings(ctx)
  );
  const synthesized = scanner.getSynthesized(ctx.program, ctx.sourceFile.fileName);
  const localHits = distinctHits(
    [...live(local), ...live(synthesized)].map((instance) => ({ instance }))
  );
  if (localHits.length > 0) return oneOrAmbiguous(localHits);

  // Imported modules: every match across them, so two modules providing the
  // instance are reported as ambiguous instead of the first import winning
  // (as resolveInstance does for the type-based lookup). Exports rank above
  // other modules' non-exported declarations: a helper module's private
  // `@impl` never competes with an instance some import exports.
  const exportedHits: ScopeHit[] = [];
  const privateHits: ScopeHit[] = [];
  for (const entry of getImportMap(ctx)) {
    const moduleSourceFile = ctx.program.getSourceFile(entry.resolvedPath);
    if (!moduleSourceFile) continue;
    const moduleSymbol = ctx.typeChecker.getSymbolAtLocation(moduleSourceFile);
    if (!moduleSymbol) continue;
    const at = { modulePath: entry.resolvedPath, specifier: entry.specifier };
    const exported = live(
      scanner.scanModule(
        ctx.typeChecker,
        moduleSymbol,
        entry.resolvedPath,
        ctx.program,
        scanWarnings(ctx)
      )
    );
    for (const instance of exported) exportedHits.push({ instance, ...at, exported: true });
    if (exported.length === 0) {
      const own = live(
        scanner.scanLocalFile(ctx.typeChecker, moduleSourceFile, ctx.program, scanWarnings(ctx))
      );
      for (const instance of own) privateHits.push({ instance, ...at, exported: false });
    }
  }
  for (const tier of [exportedHits, privateHits]) {
    const hits = distinctHits(tier);
    if (hits.length > 0) return oneOrAmbiguous(hits);
  }
  return undefined;
}

/** One instance the shared scope walk found, and where. */
interface ScopeHit {
  instance: ScannedInstance;
  modulePath?: string;
  specifier?: string;
  /** The instance is an export of `specifier` (not a non-exported local of that module). */
  exported?: boolean;
}

/**
 * The same instance reached twice (through two imports, or a barrel and its
 * source) is one hit: by its declaration after re-exports, else by (module,
 * export name), as pickResult does for the type-based lookup. The first
 * occurrence, in import order, is kept.
 */
function distinctHits(hits: readonly ScopeHit[]): ScopeHit[] {
  const seen = new Set<unknown>();
  return hits.filter(({ instance }) => {
    const key = instance.origin ?? `${instance.sourceModule}\0${instance.exportName}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function oneOrAmbiguous(hits: ScopeHit[]): ScopeHit | { ambiguous: ScopeHit[] } {
  return hits.length === 1 ? hits[0] : { ambiguous: hits };
}

function isAmbiguous(
  r: ScopeHit | { ambiguous: ScopeHit[] } | undefined
): r is { ambiguous: ScopeHit[] } {
  return r !== undefined && "ambiguous" in r;
}

/** "Ambiguous FlatMap instance for 'Box': boxA, boxB (./b). Import exactly one ..." */
function reportAmbiguousScopeHits(
  ctx: MacroContext,
  at: ts.Node | undefined,
  tcName: string,
  typeName: string,
  hits: readonly ScopeHit[]
): void {
  if (!at) return;
  const names = hits.map((h) =>
    h.specifier ? `${h.instance.exportName} (${h.specifier})` : h.instance.exportName
  );
  ctx.reportError(
    at,
    `Ambiguous ${tcName} instance for '${typeName}': ${names.join(", ")}. ` +
      `Import or declare exactly one to disambiguate.`
  );
}

/**
 * Whether an instance's declared type-constructor name serves an inferred
 * do-notation brand. Four spellings match brand `B`:
 *
 * - `B` itself (`@impl FlatMap<Task>`);
 * - the HKT-tag convention `BF` (`@impl FlatMap<OptionF>` — the same
 *   `OptionF → Option` convention as the HKT expansion table), so existing
 *   fp tags keep working without retagging;
 * - the tag convention `_BTag` (std's bare `@impl` beside
 *   `flatMapArray: FlatMap<_ArrayTag>`);
 * - a type in a namespace `B`, as Effect has them (`@impl FlatMap<Option.OptionTypeLambda>`).
 *
 * Not `Lib.B`: a name with a namespace says which `B` it is, so only its type may match.
 */
export function brandMatchesForType(forTypeString: string, brand: string): boolean {
  const [first, ...rest] = typeNameParts(forTypeString);
  return first === brand || (rest.length === 0 && nameInTag(first) === brand);
}

/** `Task` in the name of a tag, `TaskF` or `_TaskTag`. */
function nameInTag(tag: string): string | undefined {
  return (/^_(.+)Tag$/.exec(tag) ?? /^(.+)F$/.exec(tag))?.[1];
}

/** The type that an instance serves: what its type function makes, such as `Option` for `OptionF`, or its own. */
function servedType(checker: ts.TypeChecker, inst: ScannedInstance): ts.Type | undefined {
  const made = inst.forType && typeFunctionResult(inst.forType);
  return made ? checker.getTypeOfSymbol(made) : inst.forType;
}

/** Is `inst` for the alias that `valueType` goes by, `Loaded` in a `Loaded<number>`? */
function isForAlias(
  checker: ts.TypeChecker,
  inst: ScannedInstance,
  valueType: ts.Type | undefined
): boolean {
  const [alias, own] = [valueType?.aliasSymbol, servedType(checker, inst)?.aliasSymbol];
  return !!alias && !!own && isSameDeclaration(alias, own);
}

/**
 * Result of {@link resolveDoNotationInstance}: where the instance lives plus
 * its do-notation emission metadata (PEP-052 Wave 3).
 */
export interface ResolvedDoNotationInstance {
  exportName: string;
  /** Its name where it is declared: `box` for `export { box as boxFlatMap }`, `export default box` and `Boxes.box`. */
  declaredName?: string;
  /** The file it is declared in, also when it was found in another module that exports it. */
  declaredIn?: ts.SourceFile;
  /** Resolved file path for an imported instance; undefined for local-file hits. */
  modulePath?: string;
  /**
   * The specifier of THIS file's import that EXPORTS the instance
   * (`"./instances"`, `"@typesugar/fp"`): an emitted reference to it can be
   * imported from here. Undefined for local-file hits, and for an instance
   * found only as a non-exported local of the imported module (in scope for
   * resolution, but not importable from that specifier).
   */
  specifier?: string;
  /** `@do-methods` metadata, when the instance declares any. */
  doMeta?: DoNotationMeta;
  /** The module its `@do-instance-module` tag names. */
  homeModule?: string;
  /**
   * The brand the instance is declared for, when it was found by the bind's
   * type rather than by the inferred brand (a bind typed `Ok<…>` served by
   * `@impl FlatMap<Result>`): callers continue with this brand.
   */
  brand?: string;
  /**
   * The types whose values the functions of its `receiver=` take, one by one: `Ok` and `Err` for
   * `Result`. Undefined when its type doesn't say: a tag, or a built-in type (`Promise.all`
   * takes any value).
   */
  takes?: readonly ts.Type[];
}

/**
 * Scope-based (registry-free) do-notation instance lookup: find a
 * `FlatMap`/`ParCombine` instance for an inferred type-constructor brand
 * (e.g. `"Option"`, `"Effect"`) visible from `ctx.sourceFile` — a local
 * `@impl` declaration or an export of any imported module
 * (side-effect imports and re-exports included).
 *
 * This is the "HKT-aware" variant PEP-052 calls for: by the declarations of
 * the bind's type where the instance names a type or a type function, and by
 * the brand's NAME otherwise. Not `resolveInstance`'s `ts.Type`-assignability
 * matching: `FlatMap<F>`'s type parameter can be a phantom tag (`TaskF`).
 */
// Memoized per (program, file, typeclass, brand): a do-notation-heavy file
// resolves the same brand once per comprehension (and once per nested
// parallel group), but the answer cannot change within a program. WeakMap
// keying invalidates automatically across watch/LSP rebuilds. Misses are
// cached too (null) — the miss path is the expensive one (full import walk).
const doNotationResolutionCache = new WeakMap<
  ts.Program,
  Map<
    string,
    Map<ts.Type | undefined, ResolvedDoNotationInstance | { ambiguous: ScopeHit[] } | null>
  >
>();

export function resolveDoNotationInstance(
  ctx: MacroContext,
  /** The typeclass (by identity: see {@link isSameTypeclass}), normally STD_FLATMAP or STD_PAR_COMBINE. */
  typeclass: TypeclassArg,
  brand: string,
  scanner: InstanceScanner = defaultScanner,
  /**
   * Where to report two in-scope instances of the same precedence as
   * ambiguous (then none is returned), as `===` sugar does.
   */
  at?: ts.Node,
  /**
   * The bind's type. An instance for its alias comes first. One of the brand's
   * name that is for another type is passed over, and one of another name serves
   * it when its declared type is made of the same declarations (see
   * {@link instanceCoversType}).
   */
  valueType?: ts.Type
): ResolvedDoNotationInstance | AmbiguousDoNotationInstance | undefined {
  const tc = typeclassRefOf(typeclass);
  const result = resolveDoNotationInstanceCached(ctx, tc, brand, scanner, valueType);
  if (result && "ambiguous" in result) {
    reportAmbiguousScopeHits(ctx, at, tc.name, brand, result.ambiguous);
    return AMBIGUOUS_DO_NOTATION_INSTANCE;
  }
  return result;
}

/**
 * {@link resolveDoNotationInstance} found two instances and reported it: the
 * caller stops there, with no fallback and no "no instance" error.
 */
export interface AmbiguousDoNotationInstance {
  readonly ambiguous: true;
}
const AMBIGUOUS_DO_NOTATION_INSTANCE: AmbiguousDoNotationInstance = { ambiguous: true };

export function isAmbiguousDoNotationInstance(
  r: ResolvedDoNotationInstance | AmbiguousDoNotationInstance | undefined
): r is AmbiguousDoNotationInstance {
  return r === AMBIGUOUS_DO_NOTATION_INSTANCE;
}

function resolveDoNotationInstanceCached(
  ctx: MacroContext,
  tc: TypeclassRef,
  brand: string,
  scanner: InstanceScanner,
  valueType: ts.Type | undefined
): ResolvedDoNotationInstance | { ambiguous: ScopeHit[] } | undefined {
  // The cache key does not include the scanner — bypass it entirely for
  // custom scanners (test isolation) so a fresh scanner never receives a
  // stale default-scanner result.
  if (scanner !== defaultScanner) {
    return resolveDoNotationInstanceUncached(ctx, tc, brand, scanner, valueType);
  }
  let cache = doNotationResolutionCache.get(ctx.program);
  if (!cache) {
    cache = new Map();
    doNotationResolutionCache.set(ctx.program, cache);
  }
  // The typeclass is keyed by its declaration when it has one (a per-program
  // id, like the type's), else by (module, name).
  const tcKey = tc.symbol ? typeclassCacheKey(tc) : `${tc.module ?? ""}:${tc.name}`;
  const cacheKey = `${ctx.sourceFile.fileName}::${tcKey}:${brand}`;
  // The type-based match depends on the bind's type too: by identity.
  let byType = cache.get(cacheKey);
  if (!byType) cache.set(cacheKey, (byType = new Map()));
  const cached = byType.get(valueType);
  if (cached !== undefined) return cached ?? undefined;
  const result = resolveDoNotationInstanceUncached(ctx, tc, brand, scanner, valueType);
  byType.set(valueType, result ?? null);
  return result;
}

function resolveDoNotationInstanceUncached(
  ctx: MacroContext,
  tc: TypeclassRef,
  brand: string,
  scanner: InstanceScanner,
  valueType: ts.Type | undefined
): ResolvedDoNotationInstance | { ambiguous: ScopeHit[] } | undefined {
  // The brand is only the bind's printed name (CLAUDE.md "Deciding what a type
  // is"), and two libraries' `Option` print the same: an instance of that name
  // for another type is passed over. One that can't be compared stays, for
  // only its name says what it is for (`FlatMap<Effect>`, where `Effect` is a
  // namespace).
  const covers = (inst: ScannedInstance, name = brand): boolean | undefined =>
    valueType && instanceCoversType(ctx.typeChecker, inst, valueType, name);
  const find = (match: (inst: ScannedInstance) => boolean) =>
    findScannedInScope(ctx, (inst) => isSameTypeclass(inst, tc) && match(inst), scanner);
  // Exact brand spelling, or a namespace's, wins over the `BF`/`_BTag` conventions, so a
  // genuine type named e.g. `RateF` can never shadow a `Rate` instance (or
  // vice versa) just by scan order. Within one of them, two instances are
  // ambiguous.
  const findNamed = (name: string, ok: (inst: ScannedInstance) => boolean) =>
    find((inst) => typeNameParts(inst.forTypeString)[0] === name && ok(inst)) ??
    find((inst) => brandMatchesForType(inst.forTypeString, name) && ok(inst));
  // The best match first: an instance for the bind's alias itself. By the alias's
  // name, not the brand, which may be what the bind calls: `Task` in `Task.load()`.
  const alias = valueType?.aliasSymbol;
  const isOwn = (inst: ScannedInstance) =>
    isForAlias(ctx.typeChecker, inst, valueType) ||
    // By name for a tag, which can't be compared: `interface LoadedF { _tag: "Loaded" }`.
    (!!alias &&
      brandMatchesForType(inst.forTypeString, alias.name) &&
      covers(inst, alias.name) !== false);
  // `par:` chains through a static `FlatMap<Loaded>` for `type Loaded<A> = Promise<A> |
  // Promise<Failed>`: std's `ParCombine` for `Promise` covers it member by member, and
  // would go on with a `Failed` as a value. One for a union that covers the alias, `Result`
  // for `type Checked<A> = Result<A, string[]>`, knows what its members mean, and is used.
  const parChains =
    alias &&
    sameTypeclassRef(tc, STD_PAR_COMBINE) &&
    findScannedInScope(
      ctx,
      (i) => isSameTypeclass(i, STD_FLATMAP) && i.doMeta?.style === "static" && isOwn(i),
      scanner
    );
  const isAllowed = (inst: ScannedInstance) =>
    !(parChains && covers(inst) && !servedType(ctx.typeChecker, inst)?.isUnion());
  // Then the brand's name, and by type after it: a bind typed `Ok<…>` is served
  // by the instance for `Result = Ok | Err` (PEP-062 "match by type, not by name").
  // Last, for a type with no name of its own, the brand it was given decides:
  // `Task<A> | Retried<A>` is `Task`, whose instance doesn't cover the other member. It has to be
  // for one of them: std's for `Promise` isn't for a file's own class of that name.
  const isForSome = (inst: ScannedInstance) => {
    const own = comparableDeclarations(ctx.typeChecker, inst);
    if (!valueType || !own) return true;
    return partsOf(valueType).some((part) => {
      const symbol = part.getSymbol();
      return symbol && own.some((declared) => isSameDeclaration(declared, symbol));
    });
  };
  const ownName = (alias ?? valueType?.getSymbol())?.name;
  const hit =
    (alias && (findNamed(alias.name, isOwn) ?? find(isOwn))) ??
    findNamed(brand, (inst) => covers(inst) !== false && isAllowed(inst)) ??
    find((inst) => covers(inst) === true && isAllowed(inst)) ??
    (ownName === brand
      ? undefined
      : findNamed(brand, (inst) => isAllowed(inst) && isForSome(inst)));
  if (!hit) return undefined;
  if (isAmbiguous(hit)) return hit;
  const served = servedType(ctx.typeChecker, hit.instance);
  const { exportName, forTypeString, origin } = hit.instance;
  const isNamed = origin && ts.isVariableDeclaration(origin) && ts.isIdentifier(origin.name);
  return {
    exportName,
    declaredName: isNamed ? origin.name.text : undefined,
    declaredIn: origin?.getSourceFile(),
    modulePath: hit.modulePath,
    specifier: hit.exported ? hit.specifier : undefined,
    doMeta: hit.instance.doMeta,
    homeModule: hit.instance.homeModule,
    brand: brandMatchesForType(forTypeString, brand)
      ? undefined
      : ((served?.aliasSymbol ?? served?.getSymbol())?.name ?? baseTypeName(forTypeString)),
    takes: hit.instance.doMeta?.receiver ? takenTypes(ctx, hit.instance) : undefined,
  };
}

/** See {@link ResolvedDoNotationInstance.takes}. */
function takenTypes(ctx: MacroContext, inst: ScannedInstance): readonly ts.Type[] | undefined {
  const served = servedType(ctx.typeChecker, inst);
  const declarations = comparableDeclarations(ctx.typeChecker, inst);
  if (!served || !declarations) return undefined;
  if (declarations.some((d) => isBuiltinObjectSymbol(ctx.program, d))) return undefined;
  return partsOf(served);
}

const partsOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

/**
 * The parts of `type` that `instance` doesn't take: `Retried<A>`, for a bind typed
 * `Task<A> | Retried<A>` and an instance for `Task`.
 */
export function partsNotTaken(
  { takes }: ResolvedDoNotationInstance,
  type: ts.Type
): readonly ts.Type[] {
  return takes ? partsOf(type).filter((part) => !isTaken(part, takes)) : [];
}

/**
 * Is `part` a value of one of the types `takes`: of the same declaration, or of a type with the
 * members that one requires, called if it is? By name only: assignability needs the `A` of
 * `Task<A>`, which an instance doesn't say, and a member of another type is for TypeScript's
 * check of the call to find.
 */
function isTaken(part: ts.Type, takes: readonly ts.Type[]): boolean {
  if (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return true;
  // Not even by a type whose members are all optional.
  if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) return false;
  const symbol = part.getSymbol();
  const members = new Set(part.getProperties().map((member) => member.escapedName));
  return takes.some((taken) => {
    const own = taken.getSymbol();
    if (symbol && own && isSameDeclaration(own, symbol)) return true;
    if (taken.getCallSignatures().length > 0 && part.getCallSignatures().length === 0) return false;
    return taken
      .getProperties()
      .every((m) => m.flags & ts.SymbolFlags.Optional || members.has(m.escapedName));
  });
}

/**
 * The `ParCombine` with an `all=` that a `par:` over `valueType` may have been meant to use, when
 * {@link resolveDoNotationInstance} gave none:
 *
 * - one that covers the type, passed over for the alias's own `FlatMap`;
 * - one for a tag, when the type that the tag is named after covers it;
 * - one that can't be compared with the type, when it goes by the name `brand`.
 *
 * Not one for a built-in type: `Promise.all` keeps the first failure, as the chain does. What
 * any other `all` does isn't known here, a library's such as `Effect.all` included.
 *
 * `namedType` is the type that the tag is named after.
 */
export function parCombinePassedOver(
  ctx: MacroContext,
  brand: string,
  valueType: ts.Type
): { instance: string; namedType?: string } | undefined {
  const { typeChecker: checker, program } = ctx;
  const covers = (inst: ScannedInstance) => instanceCoversType(checker, inst, valueType, brand);
  // `M.Result` counts by its last name only if its type isn't known: else it is another `Result`.
  const goesByName = ({ forType, forTypeString }: ScannedInstance) => {
    if (brandMatchesForType(forTypeString, brand)) return true;
    const last = baseTypeName(forTypeString);
    return nameInTag(last) === brand || (!forType && last === brand);
  };
  const found = findScannedInScope(ctx, (inst) => {
    if (!isSameTypeclass(inst, STD_PAR_COMBINE)) return false;
    if (!inst.doMeta?.all || !inst.doMeta.receiver) return false;
    if (isBuiltinObjectSymbol(program, servedType(checker, inst)?.getSymbol())) return false;
    const named = () => {
      const forType = typeNamedByTag(checker, inst)?.type;
      return forType && covers({ ...inst, forType });
    };
    return covers(inst) ?? named() ?? goesByName(inst);
  });
  if (!found) return undefined;
  const { instance } = isAmbiguous(found) ? found.ambiguous[0] : found;
  return { instance: instance.exportName, namedType: typeNamedByTag(checker, instance)?.name };
}

/**
 * The type `Result` for an instance whose tag is `ResultF`: what that name means where the tag, or
 * else the instance, is declared. By name, as nothing else connects them, so only a warning may rest on it.
 * Not a global type: `RequestF` isn't meant for the DOM's `Request`.
 */
function typeNamedByTag(
  checker: ts.TypeChecker,
  inst: ScannedInstance
): { name: string; type: ts.Type } | undefined {
  const tag = inst.forType?.getSymbol();
  const name = tag && nameInTag(tag.name);
  if (!name) return undefined;
  const find = (at: ts.Node | undefined) =>
    at && checker.resolveName(name, at, ts.SymbolFlags.Type, /* excludeGlobals */ true);
  const found = find(tag.declarations?.[0]) ?? find(inst.origin);
  if (!found) return undefined;
  const isImport = found.flags & ts.SymbolFlags.Alias;
  const symbol = isImport ? checker.getAliasedSymbol(found) : found;
  return { name, type: checker.getDeclaredTypeOfSymbol(symbol) };
}

/**
 * The class and interface declarations a type is made of, by symbol
 * identity: one per union member (`Ok<T, E> | Err<T, E>` → {Ok, Err}), or
 * the type's own (`Ok<number, never>` → {Ok}). Undefined when any member has
 * no class or interface symbol (a primitive, `null`, an anonymous object, a
 * phantom tag): such a type is not compared this way.
 */
function declarationsOf(checker: ts.TypeChecker, type: ts.Type): ts.Symbol[] | undefined {
  const parts = type.isUnion() ? type.types : [type];
  if (parts.length === 0) return undefined;
  const out: ts.Symbol[] = [];
  for (const part of parts) {
    let sym = part.getSymbol();
    if (!sym) return undefined;
    if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    if (!(sym.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return undefined;
    out.push(sym);
  }
  return out;
}

/**
 * A tag (`interface TaskF { _tag: "Task" }`): a type without type parameters
 * says nothing about another one that it may stand for.
 */
function isTag(
  inst: ScannedInstance,
  served: ts.Type,
  declarations: readonly ts.Symbol[]
): boolean {
  const isGeneric = (part: ts.Symbol) => part.declarations?.some(isGenericDeclaration);
  return served === inst.forType && !declarations.some(isGeneric);
}

/** The declarations of the type that `inst` is for. Undefined when it doesn't say: a tag, or an object type. */
function comparableDeclarations(
  checker: ts.TypeChecker,
  inst: ScannedInstance
): readonly ts.Symbol[] | undefined {
  const served = servedType(checker, inst);
  const declarations = served && declarationsOf(checker, served);
  return declarations && !isTag(inst, served, declarations) ? declarations : undefined;
}

/**
 * Whether an instance's declared type (`Result` in `@impl FlatMap<Result>`,
 * resolved in the instance's own scope) is made of every declaration the
 * bind's type is made of: `Ok<…>`, `Err<…>`, `Result<…>` and an alias of it
 * are all served by an instance for `Result = Ok | Err`; an unrelated class
 * that happens to share a member's name is not. An instance for a type function
 * is for the type that it makes: `Option` for `OptionF { _: Option<this["__kind__"]> }`.
 * Undefined when the two can't be compared.
 */
export function instanceCoversType(
  checker: ts.TypeChecker,
  inst: ScannedInstance,
  valueType: ts.Type,
  brand: string
): boolean | undefined {
  const type = servedType(checker, inst);
  if (!type) return undefined;
  const alias = valueType.aliasSymbol;
  if (isForAlias(checker, inst, valueType)) return true;
  const instParts = declarationsOf(checker, type);
  const valueParts = declarationsOf(checker, valueType);
  const served = (part: ts.Symbol) => instParts?.some((own) => isSameDeclaration(own, part));
  if (valueParts?.every(served)) return true;
  if (instParts && isTag(inst, type, instParts)) return undefined;
  // fp's `Option` is `A | null`: never a type that classes and interfaces declare.
  if (valueParts) return instParts || type.isUnion() ? false : undefined;
  // `type Stream<A> = { tag: "cons"; … } | { tag: "nil" }`: only its alias
  // tells it from another `Stream`.
  const sameName = alias?.name === brand && (instParts || type.aliasSymbol?.name === brand);
  return sameName ? false : undefined;
}

function pickResult(
  matches: ResolvedInstance[],
  tcName: string,
  forType: ts.Type
): ResolutionResult {
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];

  // Deduplicate: the same instance reached through different paths is one
  // instance. By identity (CLAUDE.md "Deciding what a type is"): the
  // declaration it comes from, after re-exports are followed (`import { Vec }`
  // from one module and `import { Vec as V2 }` from another are both vec.ts's
  // `Vec.Eq`). Without an origin, by (module, exportName): keyed by module
  // too, since two DIFFERENT modules exporting a same-named instance are
  // genuinely ambiguous, not one instance.
  const seen = new Map<unknown, ResolvedInstance>();
  const originKeys = new Map<ts.Node, Map<string, object>>();
  const keyOf = (m: ResolvedInstance): unknown => {
    if (!m.origin) return `${m.sourceModule}\0${m.exportName}`;
    let byTc = originKeys.get(m.origin);
    if (!byTc) originKeys.set(m.origin, (byTc = new Map()));
    let key = byTc.get(m.typeclassName);
    if (!key) byTc.set(m.typeclassName, (key = {}));
    return key;
  };
  for (const m of matches) {
    const key = keyOf(m);
    if (!seen.has(key)) {
      seen.set(key, m);
    }
  }
  if (seen.size === 1) return seen.values().next().value;

  // Several instances match structurally, but exactly one is declared for the
  // requested type itself (`UserId.Eq` for a `UserId`, beside an `Email.Eq`
  // for a class of the same shape): that one is meant.
  const exact = [...seen.values()].filter((m) => m.sameTypeIdentity);
  if (exact.length === 1) return exact[0];

  return {
    kind: "ambiguous",
    typeclassName: tcName,
    forType,
    candidates: [...seen.values()],
  };
}
