/**
 * What instances a file has in scope: its own, those it imports, by name or
 * otherwise, and those of the typeclass's package. `summon`, `implicit()`,
 * derives and method calls choose among them in `instance-lookup.ts`.
 *
 * Here is also 0.5's choice of one ({@link resolveInstance}), which operators
 * and do-notation keep until PEP-073's Wave 5. An instance matches a type with
 * the same fields (`one-type.ts`), whatever the names. The nearest wins:
 * 1. Local scope — @impl-annotated values in the current file (incl. non-exported)
 * 2. Explicit imports — values imported by name
 * 3. Module-level search — scanning all exports of imported modules
 * 4. The typeclass's own package ({@link homeModules}): a typeclass reached
 *    through a re-export finds its instances where it is declared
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
  packageNameOfSpecifier,
  packageModule,
  resolveModuleInProgram,
  splitTopLevelTypeArgs,
  TS9001,
  declaringFiles,
  fileOfModule,
  typeclassRefOfSymbol,
  writtenImportsOf,
} from "@typesugar/core";
import { getDerivedCallCheck } from "./derived-call-check.js";
import {
  firstUnresolvedTagReport,
  followTypeclassSymbol,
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
  hasImplTag,
  isAutomatic,
  wholeInstance,
  type ScannedInstance,
  type DoNotationMeta,
  type ScannerCheckerFailure,
} from "./instance-scanner.js";
import { isBuiltinObjectSymbol, isBuiltinObjectType } from "./derived-in-place.js";
import {
  isGenericDeclaration,
  isSameDeclaration,
  isTypeDeclaration,
  typeFunctionResult,
} from "./type-declarations.js";
import { isOneType, isOtherUse, isSameReference, whyNotServed } from "./one-type.js";
import { isTagNeeded, keptBy, supposed, withoutTags, type ImportedName } from "./supposed.js";
import { isNamedInTag } from "./tag-agreement.js";
import { COVERS, EXACT, WHOLE_PRIMITIVE, type Fit } from "./type-matching.js";
import {
  instanceArgumentFits,
  otherFit,
  withDefaultArguments,
  typeclassArguments,
  typeParameterUses,
  membersServe,
  type TypeParameterUses,
  widened,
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
  /** How it was found, for one that was scanned. */
  detectedVia?: ScannedInstance["detectedVia"];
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

export interface ImportMapEntry {
  specifier: string;
  resolvedPath: string;
  /** Undefined for a script, which exports nothing. */
  module: ts.Symbol | undefined;
  namedImports: NamedImportBinding[];
  /** `import x from "./m.js"`. */
  defaultImport?: NamedImportBinding;
}

// Keyed per program (and per file within a program) so watch/LSP rebuilds — which
// produce a fresh program — invalidate automatically and never serve a stale map
// for an edited file.
const importMapCache = new WeakMap<object, Map<string, ImportMapEntry[]>>();

function importMapCacheFor(program: ts.Program): Map<string, ImportMapEntry[]> {
  return getOrCreateWeak(importMapCache, keptBy(program), () => new Map());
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
  for (const stmt of writtenImportsOf(ctx.sourceFile)) {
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
    const file = moduleFile ? undefined : ctx.program.getSourceFile(resolvedPath);
    const module = moduleFile ? moduleSymbol : file && checker.getSymbolAtLocation(file);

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
    entries.push({ specifier, resolvedPath, module, namedImports, defaultImport });
  }
  const { file, imports = [] } = supposed() ?? {};
  for (const added of file === ctx.sourceFile ? imports : []) addImport(ctx, entries, added);

  cache.set(key, entries);
  return entries;
}

/** Adds the import to `entries`. */
function addImport(
  ctx: Pick<MacroContext, "typeChecker" | "program" | "sourceFile">,
  entries: ImportMapEntry[],
  { name, module: specifier, isDefault }: ImportedName
): void {
  let entry = entries.find((e) => e.specifier === specifier);
  if (!entry) {
    const file = resolveModuleInProgram(ctx.program, specifier, ctx.sourceFile);
    if (!file) return;
    const module = ctx.typeChecker.getSymbolAtLocation(file);
    entry = { specifier, resolvedPath: file.fileName, module, namedImports: [] };
    entries.push(entry);
  }
  const binding = { exportName: isDefault ? "default" : name, localName: name, typeOnly: false };
  if (isDefault) entry.defaultImport ??= binding;
  else entry.namedImports.unshift(binding);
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
  if (a === b) return true;
  // The checker needn't be asked about `string` and `Date`, which most instances of a module are.
  const isApart = (t: ts.Type, other: ts.Type): boolean =>
    (t.flags & WHOLE_PRIMITIVE) !== 0 &&
    (other.flags & (WHOLE_PRIMITIVE | ts.TypeFlags.Object)) !== 0;
  if (isApart(a, b) || isApart(b, a)) return false;
  return checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
}

// remove-in 0.7.0: the export, with TS9054
/**
 * Is `candidateType` the requested type itself, by identity: the same type
 * object, or the same declaring symbol (alias, class, interface) after
 * import-alias resolution. Compared by symbol, not by name (CLAUDE.md
 * "Deciding what a type is"): `class UserId` and `class Email` with the same
 * fields are mutually assignable, but they are different symbols. Two uses of
 * one generic type share a symbol, and are told apart by their arguments, also
 * where no field has them: `Page<string>` isn't `Page<User>`.
 */
export function isSameTypeIdentity(
  checker: ts.TypeChecker,
  fieldType: ts.Type,
  candidateType: ts.Type | undefined
): boolean {
  if (!candidateType) return false;
  if (isSameReference(checker, fieldType, candidateType)) return true;
  return (
    isOfOneDeclaration(checker, fieldType, candidateType) &&
    !isOtherUse(checker, fieldType, candidateType)
  );
}

/** `Box<string>` and `Box<number>`. */
function isOfOneDeclaration(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type | undefined
): b is ts.Type {
  const symbol = typeSymbol(checker, a);
  return symbol !== undefined && !!b && symbol === typeSymbol(checker, b);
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
// Which values count
// ============================================================================

const untagged = new WeakMap<object, Map<string, boolean>>();

/** Does the file, or a module that it imports, have an instance of `tc` that lacks only the tag? */
export function hasUntagged(ctx: MacroContext, tc: TypeclassRef): boolean {
  const { typeChecker, sourceFile, program } = ctx;
  const byFile = getOrCreateWeak(untagged, keptBy(program), () => new Map<string, boolean>());
  const key = `${sourceFile.fileName}\0${typeclassCacheKey(tc)}`;
  const known = byFile.get(key);
  if (known !== undefined) return known;
  const warn = scanWarnings(ctx);
  const lacksTag = (all: readonly ScannedInstance[]): boolean => all.some((i) => !isAutomatic(i));
  const has =
    lacksTag(defaultScanner.scanLocalFile(typeChecker, sourceFile, program, warn, tc)) ||
    importedModules(ctx).some(({ module, resolvedPath }) =>
      lacksTag(defaultScanner.scanModule(typeChecker, module, resolvedPath, program, warn, tc))
    );
  byFile.set(key, has);
  return has;
}

/** `inst` as the lookup in progress reads it: 0.5 read less of a long tag. */
function asRead(inst: ScannedInstance): ScannedInstance {
  // remove-in 0.7.0: `before`, with TS9054
  const { before } = inst;
  return isTagNeeded() ? wholeInstance(inst) : before && before !== "nothing" ? before : inst;
}

/** Can the lookups of one instance use `inst`? A generic one is only for `findInstance`. */
function isCandidate(inst: ScannedInstance): boolean {
  return !inst.generic && (isTagNeeded() ? isAutomatic(inst) : inst.before !== "nothing");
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
  ctx: AskingContext,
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
    (inHome && resolveInModules(ctx, homeModules(ctx, ref), ref, forType, "assignable"));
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
  ctx: AskingContext,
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
 * `type MyCalc<T> = Calc<T>`), a variable only with an `@impl` tag. The typeclass by identity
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
  ctx: AskingContext,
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
    // A parameter was asked for as an instance; a constant is one only with a tag.
    // remove-in 0.7.0: the test of `isTagNeeded`, with TS9054
    if (!ts.isParameter(whole) && (whole.getEnd() > start || (isTagNeeded() && !hasImplTag(whole))))
      continue;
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
  ctx: AskingContext,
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

/** By program: the next one can have the same file, and warns again. */
const reportedScanFailures = new WeakMap<ts.Program, WeakMap<ts.SourceFile, Set<string>>>();

/**
 * The scanner's checker-failure callback for a resolution in `ctx`'s file: a
 * warning (CLAUDE.md: a caught checker failure that degrades must leave a
 * trace), at the node when it is in this file, else at the file, naming the
 * other file.
 */
export function scanWarnings(ctx: AskingContext): ScannerCheckerFailure {
  const early = askedEarly.get(ctx);
  if (early) return (...failure) => void early.push(failure);
  const warn = scanFailureWarnings(ctx);
  const unsaid = unsaidFailures.get(ctx.program)?.get(ctx.sourceFile);
  for (const failure of unsaid?.splice(0) ?? []) warn(...failure);
  return warn;
}

/** The scans that failed while nothing could be reported, by program and file: the next lookup says it. */
const unsaidFailures = new WeakMap<
  ts.Program,
  WeakMap<ts.SourceFile, Parameters<ScannerCheckerFailure>[]>
>();
const askedEarly = new WeakMap<AskingContext, Parameters<ScannerCheckerFailure>[]>();

/** What a lookup reads and says: an expansion's own context, or {@link askingContext}'s. */
export type AskingContext = Pick<
  MacroContext,
  "program" | "typeChecker" | "sourceFile" | "reportWarning"
>;

/**
 * A context that only asks which instances there are, for code that decides before `sourceFile` is
 * expanded. What a scan has to warn of is kept for the expansion, as each is made only once.
 */
export function askingContext(program: ts.Program, sourceFile: ts.SourceFile): AskingContext {
  const byFile = getOrCreateWeak(unsaidFailures, program, () => new WeakMap());
  const ctx: AskingContext = {
    program,
    typeChecker: program.getTypeChecker(),
    sourceFile,
    // The expansion asks the same again, and says what failed.
    reportWarning: () => {},
  };
  askedEarly.set(
    ctx,
    getOrCreateWeak(byFile, sourceFile, () => [])
  );
  return ctx;
}

/** Is `ctx` that of an expansion, which can derive too, and not one that {@link askingContext} made? */
export function isExpansion(ctx: AskingContext): ctx is MacroContext {
  return !askedEarly.has(ctx);
}

function scanFailureWarnings(ctx: AskingContext): ScannerCheckerFailure {
  return (node, error, what, kind) => {
    const sf = isSyntheticNode(node) ? undefined : node.getSourceFile?.();
    // Once per (node, what) per file: one resolution asks again for every
    // candidate, and every resolution in the file builds its own callback.
    const byFile = getOrCreateWeak(
      reportedScanFailures,
      ctx.program,
      () => new WeakMap<ts.SourceFile, Set<string>>()
    );
    const seen = getOrCreateWeak(byFile, ctx.sourceFile, () => new Set<string>());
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

function resolveFromLocalScope(
  ctx: AskingContext,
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
  const allScanned = scanner
    .scanLocalFile(typeChecker, sourceFile, ctx.program, scanWarnings(ctx), ref)
    .filter((inst) => isWorkingInstance(ctx, inst));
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
  // the same instance, which `pickResult` tells by its origin.
  const annotated = useSite
    ? scanner
        .scanDeriveCompanions(typeChecker, sourceFile, ctx.program, scanWarnings(ctx))
        .filter(
          (inst) =>
            isSameTypeclass(inst, ref) &&
            (!inst.origin ||
              companionAssignedBefore(useSite, inst.origin, typeChecker, scanWarnings(ctx)))
        )
    : [];
  const companions = [...synthesized, ...annotated].filter(
    (inst) => !useSite || isReadable(ctx, { ...inst, source: "local-scope" }, useSite)
  );
  const candidates = companions.length > 0 ? [...scanned, ...companions] : scanned;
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
 *
 * A type that a function declares follows in that function's block: only a
 * function inside the block can run later than the declaration.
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
    block: typeDecl.parent,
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
  /** What the type declaration is a statement of. */
  block: ts.Node;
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
    if (ts.isSourceFile(n) || n === check.block) break;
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
 * variable (`const f = () => ...`), or is in an object literal that does
 * (`const eq = { equals: () => ... }`); or a member (method, accessor,
 * constructor, instance property) of a class that is declared, or bound to a
 * variable, by name -- it runs once the class is used. Anything else (an
 * argument, an IIFE) has none: it may run at once.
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
  if (
    ts.isFunctionExpression(fn) ||
    ts.isArrowFunction(fn) ||
    (ts.isObjectLiteralElementLike(fn) && ts.isObjectLiteralExpression(fn.parent))
  ) {
    let [child, p]: ts.Node[] = [fn, fn.parent];
    while (
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isSatisfiesExpression(p) ||
      ts.isObjectLiteralExpression(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === child)
    ) {
      [child, p] = [p, p.parent];
    }
    return ts.isVariableDeclaration(p) && p.initializer === child ? named(p.name, p) : undefined;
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

function isStaticModifier(m: ts.ModifierLike): boolean {
  return m.kind === ts.SyntaxKind.StaticKeyword;
}

// remove-in 0.7.0: this, with TS9054: then it is `entry.defaultImport`
/** The default import counts as one by name. It didn't in typesugar 0.5 ({@link withoutTags}). */
function defaultImportOf(entry: ImportMapEntry): NamedImportBinding | undefined {
  return isTagNeeded() ? entry.defaultImport : undefined;
}

function resolveFromImports(
  ctx: AskingContext,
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

    const scanned = scanner
      .scanModule(
        typeChecker,
        moduleSymbol,
        entry.resolvedPath,
        ctx.program,
        scanWarnings(ctx),
        ref
      )
      .filter((inst) => isWorkingInstance(ctx, inst));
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
      const binding =
        entry.namedImports.find((b) => b.exportName === importedName) ??
        (importedName === "default" ? defaultImportOf(entry) : undefined);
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

/** An instance of a file's scope, with all that is read of its declaration. */
export interface ScopeInstance extends ResolvedInstance {
  /** {@link ScannedInstance.writtenType} */
  readonly writtenType?: ts.Type;
  /** A function that makes the instance: then `forType` is its head ({@link ScannedInstance.generic}). */
  readonly generic?: ScannedInstance["generic"];
  readonly tagArguments?: ScannedInstance["tagArguments"];
  /**
   * What the tag names, where neither it nor the value's members give a type:
   * `@impl Eq<Set<string>>` on `{ equals: () => true, … }`. `forType` is then `any`.
   */
  readonly namesOnly?: readonly string[];
  // remove-in 0.7.0: this, with TS9054
  /** 0.5 read another type of its tag, or none ({@link ScannedInstance.before}). */
  readonly isReread?: boolean;
}

/**
 * What makes two finds one instance of a typeclass, reached through two imports, or a barrel and
 * its source: the declaration, after re-exports, else the module and the name.
 */
export function originKey({
  origin,
  sourceModule,
  exportName,
}: Pick<ScannedInstance, "origin" | "sourceModule" | "exportName">): ts.Node | string {
  return origin ?? `${sourceModule}\0${exportName}`;
}

/** The first of `all` for each key: an instance that is reached twice counts once. */
export function firstOfEach<T>(all: readonly T[], keyOf: (one: T) => unknown): T[] {
  const byKey = new Map<unknown, T>();
  for (const one of all) {
    const key = keyOf(one);
    if (!byKey.has(key)) byKey.set(key, one);
  }
  return [...byKey.values()];
}

/** `scanned` as the lookups give one. */
function resolvedFrom(
  { typeChecker }: Pick<MacroContext, "typeChecker">,
  { name: typeclassName }: TypeclassRef,
  scanned: ScannedInstance,
  source: ResolutionSource,
  importSpecifier?: string
): ResolvedInstance {
  const { forType, forTypeString, exportName, sourceModule, origin, detectedVia } = scanned;
  return {
    kind: "resolved",
    typeclassName,
    forType: forType ?? typeChecker.getAnyType(),
    forTypeString,
    exportName,
    sourceModule,
    source,
    importSpecifier,
    declaredFor: forType,
    origin,
    detectedVia,
  };
}

/** `scanned` as what a file has of `ref`: `entry` is the import that brings it. */
export function asScopeInstances(
  ctx: Pick<MacroContext, "typeChecker">,
  scanned: readonly ScannedInstance[],
  ref: TypeclassRef,
  source: ResolutionSource,
  entry?: ImportMapEntry
): ScopeInstance[] {
  return scanned.flatMap((given) => {
    if (!isSameTypeclass(given, ref)) return [];
    const inst = wholeInstance(given);
    const namesOnly = inst.forType ? undefined : splitTopLevelTypeArgs(inst.forTypeString);
    if (namesOnly && !(inst.origin && ts.isVariableDeclaration(inst.origin))) return [];
    const [imported, ...members] = inst.exportName.split(".");
    const bindings = entry ? [...entry.namedImports, entry.defaultImport] : [];
    const binding = bindings.find((b) => b?.exportName === imported);
    const from = binding ? "explicit-import" : source;
    return {
      ...resolvedFrom(ctx, ref, inst, from, entry?.specifier),
      namesOnly,
      localName: binding && [binding.localName, ...members].join("."),
      typeOnlyImport: binding?.typeOnly,
      writtenType: inst.writtenType,
      generic: inst.generic,
      tagArguments: inst.tagArguments,
      isReread: !!inst.before,
    };
  });
}

/** An import of a file that has exports. */
export type ImportedModule = ImportMapEntry & { readonly module: ts.Symbol };

/** The modules that `ctx`'s file imports, each with what it imports by name. */
export function importedModules(
  ctx: Pick<MacroContext, "typeChecker" | "program" | "sourceFile">
): ImportedModule[] {
  return getImportMap(ctx).filter((entry): entry is ImportedModule => !!entry.module);
}

/**
 * Does a module that `ctx`'s file imports export the typeclass, under any name? `typesugar` does so
 * with a type alias.
 */
export function isExportedToFile(ctx: AskingContext, tc: TypeclassRef): boolean {
  const { typeChecker: checker } = ctx;
  const isIt = (exported: ts.Symbol): boolean => {
    const typeclass = typeclassRefOfSymbol(checker, exported);
    return !!typeclass && sameTypeclassRef(typeclass, tc);
  };
  return importedModules(ctx).some(({ module }) => checker.getExportsOfModule(module).some(isIt));
}

/**
 * Every instance of `tc` in `ctx`'s file that may be used by itself ({@link
 * isAutomatic}), whatever its type: the file's own, those it imports, by name or with
 * something else, and the companions that this pass has generated so far.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): the live
 * same-pass table is read at each call. A `derived<...>()` whose derivation fails is still in the list:
 * see {@link isWorkingInstance}.
 */
export function instancesInScope(ctx: AskingContext, tc: TypeclassRef): readonly ScopeInstance[] {
  const { typeChecker, sourceFile, program } = ctx;
  const warn = scanWarnings(ctx);
  const read = (
    scanned: readonly ScannedInstance[],
    source: ResolutionSource,
    entry?: ImportMapEntry
  ): ScopeInstance[] => asScopeInstances(ctx, scanned.filter(isAutomatic), tc, source, entry);
  return [
    ...read(
      defaultScanner.scanLocalFile(typeChecker, sourceFile, program, warn, tc),
      "local-scope"
    ),
    ...importedModules(ctx).flatMap((entry) => {
      const { module, resolvedPath } = entry;
      const scanned = defaultScanner.scanModule(
        typeChecker,
        module,
        resolvedPath,
        program,
        warn,
        tc
      );
      return read(scanned, "module-scan", entry);
    }),
    ...read(defaultScanner.getSynthesized(program, sourceFile.fileName), "local-scope"),
  ];
}

/** Not a `derived<...>()` constant whose derivation failed. */
export function isWorkingInstance(
  ctx: AskingContext,
  instance: Partial<Pick<ScannedInstance, "detectedVia" | "origin">>
): boolean {
  const { detectedVia, origin } = instance;
  // The scan reads the constant by its call, before it is expanded, and a failed one stays as written.
  if (detectedVia !== "derived-call" || !origin || !ts.isVariableDeclaration(origin)) return true;
  return getDerivedCallCheck()?.(ctx, origin) ?? true;
}

// ============================================================================
// The typeclass's own package (implicit scope of the typeclass)
// ============================================================================

/** The file that declares the typeclass. */
export const declaringFile = ({ symbol }: TypeclassRef): ts.SourceFile | undefined =>
  symbol && declaringFiles(symbol)[0];

/** The package that declares the typeclass. */
export function declaringPackage(tc: TypeclassRef): string | undefined {
  const declaring = declaringFile(tc);
  return declaring && packageNameOfSourceFile(declaring);
}

/**
 * The package that declares the typeclass, whose instances are defaults.
 * Undefined for a typeclass of the project's own: its instances are as near as
 * any other of the project.
 */
export function homeOf({ sourceFile }: AskingContext, tc: TypeclassRef): string | undefined {
  const declaring = declaringPackage(tc);
  return declaring === packageNameOfSourceFile(sourceFile) ? undefined : declaring;
}

/**
 * Where a typeclass's own instances are, when the file reaches the typeclass
 * through another module: `import type { Ord } from "typesugar"` names
 * `@typesugar/std`'s `Ord`, whose instances (`ordNumber`, ...) are exported
 * by `@typesugar/std`, which the file doesn't import. So the package that
 * declares the typeclass is searched too, as Scala's implicit scope includes
 * the typeclass's companion.
 *
 * That package, or where the file can't import it, each `<package>/instances`
 * of the packages that it does import: with pnpm and only `typesugar`
 * installed, `typesugar/instances` has what `@typesugar/std` declares.
 */
export function homeModules(ctx: AskingContext, tc: TypeclassRef): readonly ImportedModule[] {
  if (!homeOf(ctx, tc)) return [];
  const own = declaringModule(ctx, tc);
  if (own.length > 0) return own;
  const packages = importedModules(ctx).flatMap(
    ({ specifier }) => packageNameOfSpecifier(specifier) ?? []
  );
  return [...new Set(packages)].flatMap((name) => moduleAt(ctx, `${name}/instances`));
}

/** The entry of the package that declares the typeclass, if the file can import it. */
export function declaringModule(ctx: AskingContext, tc: TypeclassRef): readonly ImportedModule[] {
  const name = declaringPackage(tc);
  return name ? moduleAt(ctx, name) : [];
}

/** `specifier` as if the file imported it, so an emitted import of it resolves the same way. */
function moduleAt(
  { typeChecker, program, sourceFile }: AskingContext,
  specifier: string
): readonly ImportedModule[] {
  const file = packageModule(program, specifier, sourceFile);
  const module = file && file !== sourceFile && typeChecker.getSymbolAtLocation(file);
  if (!module) return [];
  return [{ specifier, resolvedPath: file.fileName, module, namedImports: [] }];
}

/** What the module exports, unless an import of the file brings that. */
export function homeExports(
  ctx: AskingContext,
  { module, resolvedPath }: ImportedModule,
  tc: TypeclassRef
): readonly ScannedInstance[] {
  if (importedModules(ctx).some((entry) => entry.resolvedPath === resolvedPath)) return [];
  const { typeChecker: checker, program } = ctx;
  return defaultScanner.scanModule(checker, module, resolvedPath, program, scanWarnings(ctx), tc);
}

/** What it exports only in a namespace: `TC.prettyNumber`, for `export * as TC from "./instances"`. */
export function homeNamespaces(
  ctx: AskingContext,
  { module, resolvedPath }: ImportedModule,
  tc: TypeclassRef
): readonly ScannedInstance[] {
  const { typeChecker: checker, program } = ctx;
  const warn = scanWarnings(ctx);
  return defaultScanner.scanNamespaceReexports(checker, module, resolvedPath, program, warn, tc);
}

/** The instance of `tc` for `forType` in one of the {@link homeModules}. */
export function resolveInModules(
  ctx: MacroContext,
  modules: readonly ImportedModule[],
  tc: TypeclassRef,
  forType: ts.Type,
  match: InstanceMatch = "one-type"
): ResolutionResult {
  const { typeChecker: checker } = ctx;
  const matches = modules.flatMap((home): ResolvedInstance[] => {
    const { specifier, resolvedPath } = home;
    const matching = (scanned: readonly ScannedInstance[]): ResolvedInstance[] =>
      filterMatches(
        checker,
        scanned,
        tc,
        forType,
        checker.typeToString(forType),
        resolvedPath,
        "module-scan",
        scanWarnings(ctx),
        specifier,
        false,
        match
      );
    const exported = matching(homeExports(ctx, home, tc));
    return exported.length > 0 ? exported : matching(homeNamespaces(ctx, home, tc));
  });
  return pickResult(matches, tc.name, forType);
}

// ============================================================================
// Helpers
// ============================================================================

function filterMatches(
  typeChecker: ts.TypeChecker,
  scanned: readonly ScannedInstance[],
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

  for (const inst of scanned.filter((i) => isSameTypeclass(i, ref)).map(asRead)) {
    if (!isCandidate(inst)) continue;

    // `identityOnly`: only an instance declared for this very type (by
    // symbol), not one that serves it as well.
    const sameTypeIdentity =
      isSameTypeIdentity(typeChecker, forType, inst.forType) ||
      // remove-in 0.7.0: this line, with TS9054. 0.5 didn't compare the type arguments: an
      // `Eq<number[]>` was for a `Color[]` itself.
      (!isTagNeeded() && isOfOneDeclaration(typeChecker, forType, inst.forType));
    if (identityOnly && !sameTypeIdentity) continue;
    if (!isTypeMatch(typeChecker, forType, inst.forType, onFailure, match)) continue;

    results.push({
      ...resolvedFrom({ typeChecker }, ref, inst, source, importSpecifier),
      forType,
      forTypeString,
      sourceModule,
      sameTypeIdentity,
    });
  }

  return results;
}

/** What {@link findInstanceForArguments} found. */
export type ByAllArguments =
  | { readonly kind: "whole"; readonly resolved: ResolvedInstance }
  /** Two fit equally well. */
  | { readonly kind: "ambiguous"; readonly hits: readonly ScopeHit[] }
  | NoneRead;

export interface NoneRead {
  readonly kind: "none";
  /** The instances that would need a type annotation to be compared. */
  readonly unread: readonly ScannedInstance[];
}

export interface ForArgumentsOptions {
  /** A constant of the file that isn't to be used: the one that the instance is for. */
  readonly exclude?: string;
  /** The type of the parameter to fill. */
  readonly target?: ts.Type;
}

/**
 * The in-scope instance of `tc` applied to the `wanted` arguments. For a
 * typeclass with one type parameter, only among the instances {@link
 * resolveInstance} can't compare: the scanner has no type for a tag that is
 * more than a name.
 *
 * One whose arguments are the wanted types is preferred to one that only
 * serves for them ({@link instanceArgumentFits}).
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): through
 * {@link findScannedInScope}, which reads the live same-pass table too.
 */
export function findInstanceForArguments(
  ctx: AskingContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  { target, exclude }: ForArgumentsOptions = {}
): ByAllArguments {
  const { typeChecker: checker, program } = ctx;
  const unread = new Set<ScannedInstance>();
  const readers = new Map<ScannedInstance, InstanceArguments | undefined>();
  const argumentsOf = (inst: ScannedInstance): InstanceArguments | undefined => {
    if (!readers.has(inst)) {
      readers.set(inst, instanceArguments(checker, tc, inst, wanted.length, target));
    }
    return readers.get(inst);
  };
  const find = (types: readonly WantedArgument[], exact: boolean) => {
    const hit = findScannedInScope(ctx, tc, (inst) => {
      if (inst.forType && types.length === 1) return false;
      if (inst.exportName === exclude && inst.origin?.getSourceFile() === ctx.sourceFile)
        return false;
      const own = argumentsOf(inst);
      if (!own) return false;
      const fits = (type: WantedArgument, i: number) =>
        instanceArgumentFits(checker, own.read[i], () => own.uses()[i], type, {
          exact,
          first: i === 0,
        });
      const missing = types.flatMap((type, i) => (fits(type, i) ? [] : [i]));
      // Its members could be this type's, but only its tag says whether they are, and can't be read.
      const written = splitTopLevelTypeArgs(inst.forTypeString);
      const isUnread = (i: number): boolean => {
        const [text, { type }] = [written[i], types[i]];
        const { origin } = inst;
        if (own.read[i].length > 0) return false;
        return !text || !type || !origin || isNamedInTag(program, text, type, origin) === undefined;
      };
      const maybe = (i: number) =>
        isUnread(i) &&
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
  const wide = wanted.map((type) => widened(checker, type));
  const hit = find(wanted, true) ?? find(wide, true) ?? find(wide, false);
  if (!hit) return { kind: "none", unread: [...unread] };
  if (isAmbiguous(hit)) return { kind: "ambiguous", hits: hit.ambiguous };
  return { kind: "whole", resolved: resolvedHit(ctx, tc, hit) };
}

/** A hit of {@link findScannedInScope}, as the other lookups give one. */
function resolvedHit(
  ctx: AskingContext,
  tc: TypeclassRef,
  { instance, specifier }: ScopeHit
): ResolvedInstance {
  return resolvedFrom(ctx, tc, instance, specifier ? "module-scan" : "local-scope", specifier);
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
  { forType, tagArguments, origin }: Pick<ScannedInstance, "forType" | "tagArguments" | "origin">,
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
 * Does the tag of `instance`, which gives no type for its argument `i`, name
 * `type` there? The value's members, which may take more, have to serve for it.
 */
export function isNamedOnly(
  { typeChecker: checker, program }: Pick<MacroContext, "typeChecker" | "program">,
  tc: TypeclassRef,
  { namesOnly, origin }: ScopeInstance,
  i: number,
  type: ts.Type
): boolean {
  const name = namesOnly?.[i];
  if (!name || !origin || !isNamedInTag(program, name, type, origin)) return false;
  const uses = typeParameterUses(checker, tc, checker.getTypeAtLocation(origin), undefined)[i];
  return !uses || membersServe(checker, uses, type);
}

/**
 * How well `instance`, which fits the first of the `wanted` types, fits each of
 * the others. Undefined if one of them doesn't fit.
 * Its declaration may not give them: then nothing speaks against it.
 */
export function otherFits(
  ctx: Pick<MacroContext, "typeChecker" | "program">,
  tc: TypeclassRef,
  instance: ScopeInstance,
  wanted: readonly WantedArgument[],
  target: ts.Type | undefined
): readonly Fit[] | undefined {
  const { typeChecker: checker } = ctx;
  const { origin } = instance;
  const own =
    origin && !isSyntheticNode(origin)
      ? instanceArguments(checker, tc, instance, wanted.length, target)
      : undefined;
  if (!own) return wanted.slice(1).map(() => COVERS);
  const fits = wanted.slice(1).map((asked, at) => {
    const i = at + 1;
    const { type } = asked;
    if (type && isNamedOnly(ctx, tc, instance, i, type)) return EXACT;
    return otherFit(checker, own.read[i], () => own.uses()[i], asked);
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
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
  ctx: Pick<MacroContext, "factory" | "ensureImport" | "typeChecker" | "sourceFile">,
  resolved: ResolvedInstance
): ts.Expression {
  const f = ctx.factory;
  if (resolved.source === "explicit-import" && resolved.localName && !resolved.typeOnlyImport) {
    return buildDottedReference(f, resolved.localName);
  }
  if (resolved.source !== "local-scope" && resolved.importSpecifier) {
    return buildImportedReference(ctx, resolved.exportName, resolved.importSpecifier);
  }
  return isCompanionOfBlock(resolved)
    ? buildCompanionReference(ctx, resolved, undefined)
    : buildDottedReference(f, resolved.exportName);
}

/** Is it the companion of a type that a function or a namespace of the file declares? */
export function isCompanionOfBlock({
  source,
  detectedVia,
  origin,
}: Pick<ResolvedInstance, "source" | "detectedVia" | "origin">): boolean {
  return (
    source === "local-scope" &&
    detectedVia === "derived" &&
    !!origin?.parent &&
    !ts.isSourceFile(origin.parent)
  );
}

/**
 * How `at` names `declaration`, a type or a namespace of the file: `Item` in the block that declares
 * it, and `Shop.Item` where only the namespace is in scope. Undefined where neither means it, or a
 * value of that name is another one's. Without a place, or in code that has none, what the top of
 * the file reads.
 */
export function typeNameAt(
  { typeChecker: checker, sourceFile }: Pick<MacroContext, "typeChecker" | "sourceFile">,
  declaration: ts.DeclarationStatement,
  at: ts.Node | undefined
): string | undefined {
  const written = at && ts.getOriginalNode(at);
  const site = written && !isSyntheticNode(written) ? written : sourceFile;
  const nameOf = (declared: ts.DeclarationStatement): string | undefined => {
    const name = declared.name && ts.isIdentifier(declared.name) ? declared.name.text : undefined;
    if (!name) return undefined;
    const meaning = (flags: ts.SymbolFlags, from: ts.Node): ts.Symbol | undefined =>
      checker.resolveName(name, from, flags, false);
    const { Type, Namespace, Value } = ts.SymbolFlags;
    const isMeant =
      meaning(ts.isModuleDeclaration(declared) ? Namespace : Type, site)?.declarations?.includes(
        declared
      ) && meaning(Value, site) === meaning(Value, declared);
    if (isMeant) return name;
    // `namespace Shop.Back { … }` exports `Back`.
    const isExported =
      ts.isModuleDeclaration(declared.parent) ||
      (ts.isModuleBlock(declared.parent) &&
        (ts.getCombinedModifierFlags(declared) & ts.ModifierFlags.Export) !== 0);
    if (!isExported) return undefined;
    const block = ts.isModuleBlock(declared.parent) ? declared.parent.parent : declared.parent;
    const outer = nameOf(block as ts.ModuleDeclaration);
    return outer && `${outer}.${name}`;
  };
  return nameOf(declaration);
}

/**
 * Can `at` read `instance`? Always, but for a companion: that of a type that a block declares needs a
 * name for the type there ({@link typeNameAt}), and that of a type of another file has to be
 * exported.
 */
export function isReadable(
  ctx: Pick<MacroContext, "typeChecker" | "sourceFile">,
  instance: Pick<ResolvedInstance, "source" | "detectedVia" | "origin" | "importSpecifier">,
  at: ts.Node | undefined
): boolean {
  const { origin, source, importSpecifier } = instance;
  if (source === "module-scan") return importSpecifier !== undefined;
  if (!isCompanionOfBlock(instance) || !origin || !isTypeDeclaration(origin)) return true;
  return typeNameAt(ctx, origin, at) !== undefined;
}

/** `Item.Eq`, or `Shop.Item.Eq` where only the namespace is in scope. */
function buildCompanionReference(
  ctx: Pick<MacroContext, "factory" | "typeChecker" | "sourceFile">,
  { origin, exportName }: ResolvedInstance,
  at: ts.Node | undefined
): ts.Expression {
  const type = typeNameAt(ctx, origin as ts.DeclarationStatement, at);
  const member = exportName.slice(exportName.lastIndexOf("."));
  return buildDottedReference(ctx.factory, type ? type + member : exportName);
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
 * ResolvedInstance.binding}) is named as is: it was found in that scope. The
 * companion of a type that a block declares is named as `at` reads that type
 * ({@link typeNameAt}).
 */
export function buildInstanceReferenceAt(
  ctx: MacroContext,
  resolved: ResolvedInstance,
  at: ts.Node
): ts.Expression {
  if (resolved.binding) return buildDottedReference(ctx.factory, resolved.exportName);
  if (isCompanionOfBlock(resolved)) return buildCompanionReference(ctx, resolved, at);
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
  // Not `Eq<A.Point>`: that isn't the `Point` whose companion a path names.
  const match = (inst: ScannedInstance): boolean =>
    typeNameParts(inst.forTypeString).join(".") === typeName;
  const hit = findScannedInScope(ctx, ref, match, scanner);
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
 * imported modules that export no match. Returns the one instance of
 * `tc` satisfying `match` at the first stage that has any, or `{ ambiguous }` when that stage has two distinct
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
  ctx: AskingContext,
  tc: TypeclassRef,
  match: (inst: ScannedInstance) => boolean,
  scanner: InstanceScanner = defaultScanner
): ScopeHit | { ambiguous: ScopeHit[] } | undefined {
  // A `derived<TC<T>>()` const whose derivation failed is the un-expanded
  // stub, not an instance: dropped here exactly as resolveInstance drops it,
  // so every consumer of this walk (companion-path extraction, do-notation)
  // agrees with the type-based resolver.
  const live = (scanned: readonly ScannedInstance[]): ScannedInstance[] =>
    scanned
      .filter((inst) => isSameTypeclass(inst, tc))
      .map(asRead)
      .filter((inst) => isCandidate(inst) && match(inst) && isWorkingInstance(ctx, inst));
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
    scanWarnings(ctx),
    tc
  );
  const synthesized = scanner.getSynthesized(ctx.program, ctx.sourceFile.fileName);
  const localHits = firstOfEach([...live(local), ...live(synthesized)], originKey).map(
    (instance) => ({ instance })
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
        scanWarnings(ctx),
        tc
      )
    );
    for (const instance of exported) exportedHits.push({ instance, ...at, exported: true });
    if (exported.length === 0) {
      const own = live(
        scanner.scanLocalFile(ctx.typeChecker, moduleSourceFile, ctx.program, scanWarnings(ctx), tc)
      );
      for (const instance of own) privateHits.push({ instance, ...at, exported: false });
    }
  }
  for (const tier of [exportedHits, privateHits]) {
    const hits = firstOfEach(tier, ({ instance }) => originKey(instance));
    if (hits.length > 0) return oneOrAmbiguous(hits);
  }
  return undefined;
}

/** One instance the shared scope walk found, and where. */
export interface ScopeHit {
  instance: ScannedInstance;
  modulePath?: string;
  specifier?: string;
  /** The instance is an export of `specifier` (not a non-exported local of that module). */
  exported?: boolean;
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
export function reportAmbiguousScopeHits(
  ctx: Pick<MacroContext, "reportError">,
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
 * Is `inst` for the type of `valueType` itself? By the alias, for an instance for one: `Loading`, a
 * `Task<number>`, isn't every `Task`. Else by its one declaration, not by that of a base type.
 */
function isForDeclarationOf(
  checker: ts.TypeChecker,
  inst: ScannedInstance,
  valueType: ts.Type | undefined
): boolean {
  if (servedType(checker, inst)?.aliasSymbol) return isForAlias(checker, inst, valueType);
  const symbol = valueType?.getSymbol();
  const [own, ...others] = comparableDeclarations(checker, inst) ?? [];
  return !!symbol && !!own && others.length === 0 && isSameDeclaration(own, symbol);
}

/**
 * Result of {@link resolveDoNotationInstance}: where the instance lives plus
 * its do-notation emission metadata (PEP-052 Wave 3).
 */
export interface ResolvedDoNotationInstance {
  exportName: string;
  /** Its name where it is declared: `box` for `export { box as boxFlatMap }`, `export default box` and `Boxes.box`. */
  declaredName?: string;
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
  readonly resolved: ResolvedInstance;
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
  object,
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

/** What {@link resolveDoNotationInstance} would find if a value without a tag were an instance. */
export function doInstanceWithoutTags(
  ctx: MacroContext,
  tc: TypeclassRef,
  brand: string,
  valueType?: ts.Type
): ResolvedDoNotationInstance | undefined {
  if (!hasUntagged(ctx, tc)) return undefined;
  const result = withoutTags(ctx.program, () =>
    resolveDoNotationInstanceCached(ctx, tc, brand, defaultScanner, valueType)
  );
  return result && !("ambiguous" in result) ? result : undefined;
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
  const cache = getOrCreateWeak(doNotationResolutionCache, keptBy(ctx.program), () => new Map());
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
    findScannedInScope(ctx, tc, match, scanner);
  // The bind's own type, whatever its tag calls that (`Lib.Task`, or `T` for an `import { Task as T }`),
  // the exact brand spelling, or a namespace's, wins over the `BF`/`_BTag` conventions, so a
  // genuine type named e.g. `RateF` can never shadow a `Rate` instance (or
  // vice versa) just by scan order. Within one of them, the nearest instance is used, and two as
  // near are ambiguous. A type function that is named by the convention counts as that, whatever it
  // makes: a file's own `TaskF` is nearer than an imported one.
  const findNamed = (name: string, ok: (inst: ScannedInstance) => boolean) =>
    find(
      (inst) =>
        (typeNameParts(inst.forTypeString)[0] === name ||
          (!brandMatchesForType(inst.forTypeString, name) &&
            isForDeclarationOf(ctx.typeChecker, inst, valueType))) &&
        ok(inst)
    ) ?? find((inst) => brandMatchesForType(inst.forTypeString, name) && ok(inst));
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
    findScannedInScope(ctx, STD_FLATMAP, (i) => i.doMeta?.style === "static" && isOwn(i), scanner);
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
    (alias && findNamed(alias.name, isOwn)) ??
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
    modulePath: hit.modulePath,
    specifier: hit.exported ? hit.specifier : undefined,
    doMeta: hit.instance.doMeta,
    homeModule: hit.instance.homeModule,
    brand: brandMatchesForType(forTypeString, brand)
      ? undefined
      : ((served?.aliasSymbol ?? served?.getSymbol())?.name ?? baseTypeName(forTypeString)),
    takes: hit.instance.doMeta?.receiver ? takenTypes(ctx, hit.instance) : undefined,
    resolved: resolvedHit(ctx, tc, hit),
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
  { takes }: Pick<ResolvedDoNotationInstance, "takes">,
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
  const found = findScannedInScope(ctx, STD_PAR_COMBINE, (inst) => {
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

  // The same instance reached through different paths is one instance (`import { Vec }` from one
  // module and `import { Vec as V2 }` from another are both vec.ts's `Vec.Eq`).
  const distinct = firstOfEach(matches, originKey);
  if (distinct.length === 1) return distinct[0];

  // Several instances match structurally, but exactly one is declared for the
  // requested type itself (`UserId.Eq` for a `UserId`, beside an `Email.Eq`
  // for a class of the same shape): that one is meant.
  const exact = distinct.filter((m) => m.sameTypeIdentity);
  if (exact.length === 1) return exact[0];

  return {
    kind: "ambiguous",
    typeclassName: tcName,
    forType,
    candidates: distinct,
  };
}
