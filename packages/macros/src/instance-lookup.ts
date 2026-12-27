/**
 * Finding an instance (PEP-073, "Finding one"). One rule for each use: of the
 * instances that fit the type, the best match wins, then the nearest. A generic
 * one, `eqSet` for `Eq<Set<Money>>`, then needs others, `Eq<Money>`, which are
 * found the same way. The winner is final: if one of those is missing, the next
 * best isn't tried.
 *
 * Types and typeclasses are compared through the checker, never by name
 * (CLAUDE.md "Deciding what a type is"). Shape (CLAUDE.md "Resolving things a
 * macro just generated"): what the sources declare is cached for each program
 * and file, and the live same-pass table is read at each lookup.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  getOrCreateWeak,
  importOf,
  isSyntheticNode,
  packageNameOfSourceFile,
  packageModule,
} from "@typesugar/core";
import {
  asScopeInstances,
  companionAssignedBefore,
  findInstanceForArguments,
  importedModules,
  instancesInScope,
  isCompanionOfBlock,
  isNamedOnly,
  isTypeMatch,
  isWorkingInstance,
  otherFit,
  otherFits,
  scanWarnings,
  type ResolvedInstance,
  type ScopeInstance,
} from "./instance-resolver.js";
import {
  derivedTypeclassesOf,
  exportedCompanionOwner,
  instanceScanner,
  isTypeDeclaration,
  isAutomatic,
  type ScannedInstance,
} from "./instance-scanner.js";
import { isPartOfUnion } from "./extension-imports.js";
import type { InstanceType, OtherTypes } from "./generic-instance.js";
import { keptBy } from "./supposed.js";
import {
  typeParameterUses,
  type TypeParameterUses,
  type WantedArgument,
} from "./type-arguments.js";
import { aliasUsesOf, isSameType, isTypeReference, membersOf } from "./same-type.js";
import {
  bindingsFor,
  coverOf,
  goalOf,
  hasParameter,
  constraintOf,
  isForBound,
  isForType,
  matchHead,
  type Fit,
  type Goal,
  type InstanceHead,
} from "./type-matching.js";
import { sameTypeclassRef, typeclassCacheKey, type TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// Instances, and how near they are
// ============================================================================

/** 1: the file. 2: a name it imports. 3: another export of a module it imports. 4: the typeclass's package. */
export type Place = 1 | 2 | 3 | 4;

/** An instance, as a file has it. */
export interface PlacedInstance {
  readonly resolved: ScopeInstance;
  /** The typeclass that it was looked up for: its own, or one that this extends. */
  readonly typeclass: TypeclassRef;
  readonly place: Place;
  /** The declaration it stands for: `eqString`'s, for `const eqText: Eq<string> = eqString`. */
  readonly identity: ts.Node | string;
  /** The typeclass's own package declares it. */
  readonly isStd: boolean;
}

/** What the file calls `instance`: `eqText`, or `Money.Eq`. A default export's name is its constant's. */
export function nameOf({ resolved }: PlacedInstance): string {
  const { localName, exportName, origin } = resolved;
  if (localName) return localName;
  const declared =
    origin && (ts.isVariableDeclaration(origin) || ts.isFunctionDeclaration(origin))
      ? origin.name
      : undefined;
  return isDefaultExport(resolved) && declared && ts.isIdentifier(declared)
    ? declared.text
    : exportName;
}

export function isDefaultExport({ exportName }: ResolvedInstance): boolean {
  return exportName === "default";
}

/** The type that an instance is for. */
function headOf({ forType, generic }: ScopeInstance): InstanceHead {
  return { type: forType, params: generic?.params ?? [] };
}

/**
 * The declaration that a constant stands for: `const eqText = eqString` is
 * std's `eqString`, and `const eqMoney = Money.Eq` is what the derive on `Money`
 * makes. Followed through the checker, from what the sources declare.
 */
function standsFor(ctx: MacroContext, tc: TypeclassRef, node: ts.Node, depth = 0): ts.Node {
  const { typeChecker: checker, program } = ctx;
  const value = ts.isVariableDeclaration(node) ? node.initializer : undefined;
  if (!value || depth > 20) return node;
  if (!ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return node;
  const target = (n: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(n);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  const next = target(value)?.declarations?.find(ts.isVariableDeclaration);
  if (next) return next === node ? node : standsFor(ctx, tc, next, depth + 1);
  if (!ts.isPropertyAccessExpression(value)) return node;
  const owner = target(value.expression) ?? typeNamed(ctx, value.expression);
  const derives = (d: ts.Declaration): boolean =>
    derivedTypeclassesOf(checker, d, program, () => {}).some(
      (x) => x.name === value.name.text && sameTypeclassRef(x.typeclass, tc)
    );
  return owner?.declarations?.find(derives) ?? node;
}

/** The type that `node` names, for an interface whose companion isn't made yet. */
function typeNamed({ typeChecker: checker }: MacroContext, node: ts.Node): ts.Symbol | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  const meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Alias;
  const symbol = checker.resolveName(node.text, node, meaning, false);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The package that declares the typeclass. */
function declaringPackage({ symbol }: TypeclassRef): string | undefined {
  const declaring = symbol?.declarations?.[0]?.getSourceFile();
  return declaring && packageNameOfSourceFile(declaring);
}

/**
 * The package that declares the typeclass, whose instances are defaults.
 * Undefined for a typeclass of the project's own: its instances are as near as
 * any other of the project.
 */
function homeOf({ sourceFile }: MacroContext, tc: TypeclassRef): string | undefined {
  const declaring = declaringPackage(tc);
  return declaring === packageNameOfSourceFile(sourceFile) ? undefined : declaring;
}

/** `resolved` with what decides between it and others. */
export function placed(
  ctx: MacroContext,
  tc: TypeclassRef,
  resolved: ScopeInstance
): PlacedInstance {
  const { origin, source, sourceModule, exportName } = resolved;
  const isOf = (home: string | undefined, node: ts.Node | string | undefined): boolean => {
    const file = typeof node === "object" ? node.getSourceFile() : undefined;
    return !!home && !!file && packageNameOfSourceFile(file) === home;
  };
  let identity: ts.Node | string | undefined;
  const standing = (): ts.Node | string =>
    (identity ??= origin ? standsFor(ctx, tc, origin) : `${sourceModule}\0${exportName}`);
  return {
    resolved,
    typeclass: tc,
    place:
      source === "local-scope"
        ? 1
        : source === "explicit-import"
          ? 2
          : isOf(homeOf(ctx, tc), origin)
            ? 4
            : 3,
    get identity() {
      return standing();
    },
    get isStd() {
      const by = standing();
      const isOfThisFile = typeof by === "object" && by.getSourceFile() === ctx.sourceFile;
      return !isOfThisFile && isOf(declaringPackage(tc), by);
    },
  };
}

// ============================================================================
// Which instances fit
// ============================================================================

export interface Fitting {
  readonly instance: PlacedInstance;
  readonly fit: Fit;
  /** How well it fits the other types of a typeclass that is applied to several. */
  readonly otherFits?: readonly Fit[];
}

/** How well something fits, for each type. */
type Fits = Pick<Fitting, "fit" | "otherFits">;

const fitsOf = ({ fit, otherFits = [] }: Fits): readonly Fit[] => [fit, ...otherFits];

/** Is `a` at least as good for every type? */
function fitsAsWell(a: Fits, b: Fits): boolean {
  const other = fitsOf(b);
  return fitsOf(a).every((fit, i) => fit >= other[i]);
}

/** Is `a` at least as good for every type, and better for one? */
export function fitsBetter(a: Fits, b: Fits): boolean {
  return fitsAsWell(a, b) && !fitsAsWell(b, a);
}

/** Is it for the types themselves? */
export function isExactFit(fits: Fits): boolean {
  return fitsOf(fits).every((fit) => fit === 3);
}

/** Some instances of one typeclass, and which of them fit the types asked for so far. */
interface Pool {
  readonly all: readonly PlacedInstance[];
  readonly exact: Map<ts.Type, readonly Fitting[]>;
  readonly covering: Map<ts.Type, readonly Fitting[]>;
  /** {@link companionsOf} a type that fit it: only in `near`. */
  readonly companions: Map<ts.Type, readonly Fitting[]>;
}

/** The instances of one typeclass that a file has. */
interface Pools {
  /** How many companions this pass had made when `near` was read. */
  readonly made: number;
  /** The file's own, and what its imports have. */
  readonly near: Pool;
  /** The typeclass's package, read when it is first asked for. */
  readonly home: () => Pool;
  /** Searched if nothing else fits: see {@link namespacedInstances}. */
  readonly namespaced: () => readonly PlacedInstance[];
}

const pools = new WeakMap<object, Map<string, Pools>>();

function poolsOf(ctx: MacroContext, tc: TypeclassRef): Pools {
  const { program, sourceFile } = ctx;
  const byFile = getOrCreateWeak(pools, keptBy(program), () => new Map<string, Pools>());
  const key = `${sourceFile.fileName}\0${typeclassCacheKey(tc)}`;
  const made = instanceScanner.getSynthesized(program, sourceFile.fileName).length;
  const known = byFile.get(key);
  if (known?.made === made) return known;
  const pool = (all: readonly ScopeInstance[]): Pool => ({
    all: all.map((i) => placed(ctx, tc, i)),
    exact: new Map(),
    covering: new Map(),
    companions: new Map(),
  });
  let home: Pool | undefined;
  let namespaced: readonly PlacedInstance[] | undefined;
  const read: Pools = {
    made,
    near: pool([...instancesInScope(ctx, tc), ...comingCompanions(ctx, tc)]),
    home: known?.home ?? (() => (home ??= pool(homeInstances(ctx, tc)))),
    namespaced:
      known?.namespaced ?? (() => (namespaced ??= pool(namespacedInstances(ctx, tc)).all)),
  };
  byFile.set(key, read);
  return read;
}

/** Has the file no instance of `tc` that is nearer than `instance`, for whatever type? */
export function isNearest(ctx: MacroContext, tc: TypeclassRef, instance: PlacedInstance): boolean {
  const { all } = poolsOf(ctx, tc).near;
  return !all.some((i) => i.place < instance.place && !i.resolved.generic);
}

/** The companions that the file's `@derive` tags will make, and haven't yet: in its functions too. */
function comingCompanions(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const { typeChecker, sourceFile, program } = ctx;
  const coming = instanceScanner
    .scanAllDeriveCompanions(typeChecker, sourceFile, program, scanWarnings(ctx))
    .filter((i) => !isMade(ctx, i));
  return asScopeInstances(ctx, coming, tc, "local-scope");
}

/** Has this pass made the companion? Two functions can each have a type of one name. */
function isMade(
  { sourceFile, program }: MacroContext,
  { exportName, origin }: Pick<ScannedInstance, "exportName" | "origin">
): boolean {
  return instanceScanner
    .getSynthesized(program, sourceFile.fileName)
    .some((made) => made.exportName === exportName && made.origin === origin);
}

/**
 * Can `at` read `instance` by its name? Always, but for the companion of a type that a block
 * declares: `Local.Eq` can be read where `Local` means that type, and no value hides it. Without a
 * place, or in code that has none, only what the top of the file can read.
 */
export function isReadable(
  { typeChecker: checker }: MacroContext,
  resolved: ResolvedInstance,
  at: ts.Node | undefined
): boolean {
  const { origin } = resolved;
  if (!isCompanionOfBlock(resolved) || !origin || !isTypeDeclaration(origin)) return true;
  const site = at && ts.getOriginalNode(at);
  const name = origin.name?.text;
  if (!site || !name || isSyntheticNode(site)) return false;
  const meaning = (flags: ts.SymbolFlags, from: ts.Node): ts.Symbol | undefined =>
    checker.resolveName(name, from, flags, false);
  return (
    !!meaning(ts.SymbolFlags.Type, site)?.declarations?.includes(origin) &&
    meaning(ts.SymbolFlags.Value, site) === meaning(ts.SymbolFlags.Value, origin)
  );
}

/** Will a `@derive` of the file make `instance`, later in this pass? */
function isComing(ctx: MacroContext, { resolved }: PlacedInstance): boolean {
  const { source, detectedVia } = resolved;
  return source === "local-scope" && detectedVia === "derived" && !isMade(ctx, resolved);
}

/** Is it a constant of the file, which has no value until the file gets there? */
function isLocalConstant(
  { sourceFile }: MacroContext,
  { resolved: { source, origin } }: PlacedInstance
): boolean {
  return (
    source === "local-scope" &&
    origin?.getSourceFile() === sourceFile &&
    ts.isVariableDeclaration(origin) &&
    !(ts.getCombinedModifierFlags(origin) & ts.ModifierFlags.Ambient)
  );
}

/** A module that has the instances of a typeclass's package. */
interface HomeModule {
  readonly specifier: string;
  readonly file: ts.SourceFile;
  readonly module: ts.Symbol;
}

/**
 * The typeclass's package, or where the file can't import that, each
 * `<package>/instances` of the packages that it does import: with pnpm and only
 * `typesugar` installed, `typesugar/instances` has what `@typesugar/std` declares.
 */
function homeModules(ctx: MacroContext, tc: TypeclassRef): readonly HomeModule[] {
  const home = homeOf(ctx, tc);
  if (!home) return [];
  const read = (specifier: string, member?: ts.SourceFile): HomeModule[] => {
    const file = packageModule(ctx.program, specifier, ctx.sourceFile, member);
    const module = file && ctx.typeChecker.getSymbolAtLocation(file);
    if (!module) return [];
    return [{ specifier, file, module }];
  };
  const own = read(home, tc.symbol?.declarations?.[0]?.getSourceFile());
  if (own.length > 0) return own;
  const packages = importedModules(ctx).flatMap(
    ({ entry }) => /^(?:@[^/]+\/)?[^./@][^/]*/.exec(entry.specifier)?.[0] ?? []
  );
  return [...new Set(packages)].flatMap((name) => read(`${name}/instances`));
}

/** What the typeclass's package exports, for a file that doesn't import it. */
function homeInstances(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const { typeChecker, program } = ctx;
  const imported = importedModules(ctx).map(({ entry }) => entry.resolvedPath);
  return homeModules(ctx, tc)
    .filter(({ file }) => !imported.includes(file.fileName))
    .flatMap((home) => {
      const { file, module } = home;
      const warn = scanWarnings(ctx);
      const scanned = instanceScanner.scanModule(typeChecker, module, file.fileName, program, warn);
      return fromPackage(ctx, tc, home, scanned);
    });
}

/** What the typeclass's package exports only as `TC.prettyNumber`: `export * as TC from "./instances"`. */
function namespacedInstances(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const { typeChecker, program } = ctx;
  const warn = scanWarnings(ctx);
  return homeModules(ctx, tc).flatMap((home) => {
    const { specifier, file, module } = home;
    try {
      const { fileName } = file;
      const scanned = instanceScanner.scanNamespaceReexports(
        typeChecker,
        module,
        fileName,
        program,
        warn
      );
      return fromPackage(ctx, tc, home, scanned);
    } catch (e) {
      ctx.reportWarning(
        ctx.sourceFile,
        `typesugar could not search ${specifier}'s namespace exports for a ${tc.name} ` +
          `instance (${e instanceof Error ? e.message : String(e)}); they were skipped.`
      );
      return [];
    }
  });
}

/** Those of `scanned` that the typeclass's own package declares: an `/instances` entry can have others. */
function fromPackage(
  ctx: MacroContext,
  tc: TypeclassRef,
  { specifier: importSpecifier }: HomeModule,
  scanned: readonly ScannedInstance[]
): ScopeInstance[] {
  return asScopeInstances(ctx, scanned.filter(isAutomatic), tc, "module-scan")
    .map((i) => ({ ...i, importSpecifier }))
    .filter((i) => placed(ctx, tc, i).place === 4);
}

/** `Money.Eq` of a type that the file has no name for, as far as the typeclass's package. */
function companionsOf(ctx: MacroContext, tc: TypeclassRef, type: ts.Type): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const symbols = new Set([type.aliasSymbol, type.symbol]);
  return [...symbols].flatMap((symbol) => {
    const file = symbol?.declarations?.[0]?.getSourceFile();
    if (!symbol || !file || file === sourceFile || !checker.getSymbolAtLocation(file)) return [];
    const warn = scanWarnings(ctx);
    const scanned = instanceScanner
      .scanCompanions(checker, symbol, file.fileName, program, warn)
      .filter((i) => isAutomatic(i) && i.exportName.includes("."));
    const companions = asScopeInstances(ctx, scanned, tc, "module-scan");
    const nameOf = (exported: ts.Symbol): string | undefined =>
      exportedCompanionOwner(
        checker,
        exported,
        companions[0].origin as ts.Declaration,
        exported.name
      );
    const from = companions.length > 0 && importOf(program, checker, sourceFile, symbol, nameOf);
    if (!from) return [];
    return companions.map((i): PlacedInstance => {
      const exportName = from.name + i.exportName.slice(i.exportName.indexOf("."));
      return {
        ...placed(ctx, tc, { ...i, exportName, importSpecifier: from.module }),
        place: 4,
      };
    });
  });
}

/** The instances of `pool` for `goal` itself. */
function exactOf(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  pool: readonly PlacedInstance[]
): Fitting[] {
  const { typeChecker: checker } = ctx;
  const fits = (instance: PlacedInstance): boolean => {
    const { forType, writtenType, generic, namesOnly } = instance.resolved;
    if (namesOnly) return !!goal.type && isNamedOnly(ctx, tc, instance.resolved, 0, goal.type);
    if (generic) {
      const head = headOf(instance.resolved);
      return !!goal.type && !isForBound(head) && !!bindingsFor(checker, head, goal.type);
    }
    const isFor = (t: ts.Type): boolean => isForType(checker, goal, t, scanWarnings(ctx));
    return isFor(forType) || (!!writtenType && isFor(writtenType));
  };
  return pool.filter(fits).map((instance) => ({ instance, fit: 3 }));
}

/** The instances of `pool` for a type or a bound that covers `goal`. */
function coveringOf(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  pool: readonly PlacedInstance[]
): Fitting[] {
  const { typeChecker: checker } = ctx;
  // Both can be assigned to any bound, and say nothing about the value.
  const { Any, Never } = ts.TypeFlags;
  const type = goal.type && !(goal.type.flags & (Any | Never)) ? goal.type : undefined;
  return pool.flatMap((instance): Fitting[] => {
    const { forType, generic, namesOnly } = instance.resolved;
    if (namesOnly) return [];
    if (generic) {
      const head = headOf(instance.resolved);
      const isCovered = type && isForBound(head) && bindingsFor(checker, head, type);
      return isCovered ? [{ instance, fit: 1 }] : [];
    }
    const fit = coverOf(checker, tc, goal, forType, scanWarnings(ctx));
    return fit ? [{ instance, fit }] : [];
  });
}

/** `instance` with how well it fits `sought`, if it does. */
export function fittingFor(
  ctx: MacroContext,
  { typeclass, type, others }: InstanceType,
  instance: PlacedInstance
): Fitting | undefined {
  const goal = goalOf(type);
  const fitting = [
    ...exactOf(ctx, typeclass, goal, [instance]),
    ...coveringOf(ctx, typeclass, goal, [instance]),
  ];
  return forOthers(fitting, others)[0];
}

/** Those that fit the other types too. */
function forOthers(fitting: readonly Fitting[], others?: OtherTypes): readonly Fitting[] {
  if (!others) return fitting;
  return fitting.flatMap((f) => {
    const otherFits = others.fitsOf(f.instance.resolved);
    return otherFits ? [{ ...f, otherFits }] : [];
  });
}

/** What keeps an instance out of a lookup for `goal`. */
export type Without = (instance: PlacedInstance, goal: Goal) => boolean;

/** Where {@link fittingInstances} looks, and what it leaves out. */
export interface Where {
  readonly without?: Without;
  /** Not in the typeclass's package. */
  readonly nearOnly?: boolean;
  /** The other types that `tc` is applied to. */
  readonly others?: OtherTypes;
  /** What the instance is used in: see {@link isReadable}. */
  readonly at?: ts.Node;
}

/**
 * The instances of `tc` that fit `goal`: only those for the type itself, if there are any. Not
 * where there are other types: one that only covers this type can be better for those.
 */
export function fittingInstances(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  { without, nearOnly = false, others, at }: Where = {}
): readonly Fitting[] {
  const { near, home, namespaced } = poolsOf(ctx, tc);
  const { type } = goal;
  const usable = (all: readonly Fitting[]): readonly Fitting[] =>
    forOthers(all, others).filter(
      ({ instance: i }) =>
        !without?.(i, goal) && isWorkingInstance(ctx, i.resolved) && isReadable(ctx, i.resolved, at)
    );
  const known = (all: Pool["exact"], find: () => readonly Fitting[]): readonly Fitting[] => {
    const found = (type && all.get(type)) ?? find();
    if (type) all.set(type, found);
    return found;
  };
  const inPools = (some: readonly Pool[]): readonly Fitting[] => {
    const exact = some.flatMap((p) => known(p.exact, () => exactOf(ctx, tc, goal, p.all)));
    // Any other instance for the type itself is nearer than its own companion.
    const isSettled = usable(exact).some(
      ({ instance: { place, resolved } }) => place < 4 && !resolved.generic
    );
    const companions =
      isSettled || !type
        ? []
        : known(near.companions, () => exactOf(ctx, tc, goal, companionsOf(ctx, tc, type)));
    const isExact = usable([...exact, ...companions]);
    if (isExact.length > 0 && !others) return isExact;
    const covering = some.flatMap((p) => known(p.covering, () => coveringOf(ctx, tc, goal, p.all)));
    return [...isExact, ...usable(covering)];
  };
  const found = inPools(nearOnly ? [near] : [near, home()]);
  if (found.length > 0 || nearOnly) return found;
  const own = usable(exactOf(ctx, tc, goal, namespaced()));
  if (own.length > 0 && !others) return own;
  return [...own, ...usable(coveringOf(ctx, tc, goal, namespaced()))];
}

/** What says which of several instances is used. */
export interface Match extends Fits {
  /** What it is for: its type, or the bound that its types meet. */
  readonly forType: ts.Type;
  readonly isAlsoFor: (type: ts.Type) => boolean;
  readonly place: Place;
  readonly identity: ts.Node | string;
}

export function matchOf(ctx: MacroContext, { instance, fit, otherFits }: Fitting): Match {
  const { resolved, typeclass, place, identity } = instance;
  const head = headOf(resolved);
  const bound = isForBound(head) ? constraintOf(head.type) : undefined;
  return {
    fit,
    otherFits,
    forType: bound ? ctx.typeChecker.getTypeFromTypeNode(bound) : head.type,
    isAlsoFor: (type) => fittingFor(ctx, { typeclass, type }, instance) !== undefined,
    place,
    identity,
  };
}

/**
 * Is `a` more specific than `b`? `b` serves what `a` is for too, and not the reverse: `Eq<Pair<A,
 * string>>` against `Eq<Pair<A, B>>`, and `Eq<S>` for each `S extends UserId` against `Eq<string>`.
 */
function isMoreSpecific(a: Match, b: Match): boolean {
  return b.isAlsoFor(a.forType) && !a.isAlsoFor(b.forType);
}

/**
 * The best match, then the nearest. One is a better match if it is at least as
 * good for every type that the typeclass is applied to, and better for one.
 * Several where none is, and those are equally near. The one rule, also for
 * the instances of several typeclasses that have a method of one name.
 */
export function bestOf<T>(all: readonly T[], match: (one: T) => Match): readonly T[] {
  if (all.length < 2) return all;
  const matches = all.map((one) => ({ one, ...match(one) }));
  const isBeaten = (m: Match): boolean =>
    matches.some((o) => fitsBetter(o, m) || (fitsAsWell(o, m) && isMoreSpecific(o, m)));
  const matching = matches.filter((m) => !isBeaten(m));
  const place = Math.min(...matching.map((m) => m.place));
  const nearest = matching.filter((m) => m.place === place);
  // One declaration that comes through two imports is one instance.
  const apart = new Map<ts.Node | string, T>();
  for (const { identity, one } of nearest) if (!apart.has(identity)) apart.set(identity, one);
  return [...apart.values()];
}

/** {@link bestOf} the instances of one typeclass. With a `tie`, `best` is only the first. */
export function choose(
  ctx: MacroContext,
  fitting: readonly Fitting[]
): { best: Fitting; tie?: readonly PlacedInstance[] } {
  const [best, ...more] = bestOf(fitting, (f) => matchOf(ctx, f));
  return { best, tie: more.length > 0 ? [best, ...more].map((f) => f.instance) : undefined };
}

// ============================================================================
// An instance, and those that it needs
// ============================================================================

/** The instance that a use gets, with one for each parameter of a generic one. */
export interface Found extends Fitting {
  readonly sought: InstanceType;
  readonly needs: readonly Part[];
}

/** A type inside a container that nothing fits, and that a derive takes apart as it does a field. */
export interface TakenApart {
  readonly sought: InstanceType;
  /**
   * Writes the instance: `{ equals: …, notEquals: … }`. `isTyped`: the place that
   * it is written in says of which type it is.
   */
  readonly apart: (isTyped: boolean) => ts.Expression;
}

/** What a generic instance is given for a parameter. */
export type Part = Found | TakenApart;

export function isTakenApart(part: object): part is TakenApart {
  return "apart" in part;
}

/** A generic instance that was chosen on the way to what failed. */
export interface Step {
  readonly sought: InstanceType;
  /** Undefined for a derive, which handles `sought` in place: an array by its elements. */
  readonly by?: PlacedInstance;
  readonly needs: InstanceType;
}

type Reason =
  /**
   * `outOfReach` is the type's own companion, if that can't be read here ({@link isReadable}).
   * `later` is what a `@derive` makes below: `summon` derives a copy instead.
   */
  | {
      readonly why: "missing";
      readonly outOfReach?: PlacedInstance;
      readonly later?: PlacedInstance;
    }
  /** The type is a use of an alias that names `end`, which can't be followed without a new type. */
  | { readonly why: "alias"; readonly end: ts.Symbol }
  | {
      readonly why: "ambiguous";
      readonly candidates: readonly PlacedInstance[];
      /** They are for types that only cover the one asked for. */
      readonly covers: boolean;
    }
  | { readonly why: "loop" | "endless" }
  /** `by` doesn't have its value yet where it is used. */
  | { readonly why: "early"; readonly by: PlacedInstance };

/** Why there is no instance: what is sought is at the end of `steps`. */
export type Failure = Reason & { readonly sought: InstanceType; readonly steps: readonly Step[] };

export function isFound(result: Found | Failure): result is Found {
  return "needs" in result;
}

/** Could deriving the type give what `failure` didn't find? Not if something was found, and can't be used. */
export function isOnlyMissing({ why, steps }: Failure): boolean {
  return why === "missing" && steps.length === 0;
}

function isFailure(result: Part | Failure): result is Failure {
  return "why" in result;
}

export interface LookupOptions {
  /** What isn't to be used. */
  readonly without?: Without;
  /** Where the instance is read, if that is where it is written. */
  readonly useSite?: ts.Node;
  /** The other types that the typeclass is applied to. */
  readonly others?: OtherTypes;
}

/** How a lookup is made. */
export interface Search {
  readonly without?: Without;
  /** What the instance is used in: see {@link isReadable}. */
  readonly at?: ts.Node;
  /**
   * What a derive does with a requirement that nothing fits: writes the
   * instance itself, or says why it can't. Undefined if it has nothing to say.
   */
  readonly takeApart?: (
    sought: InstanceType,
    steps: readonly Step[]
  ) => TakenApart["apart"] | Failure | undefined;
  /** What it has found so far, by the type: `Map<T, T>` needs an `Eq<T>` twice. */
  readonly known: Map<ts.Type, Found[]>;
}

export function newSearch(how: Omit<Search, "known"> = {}): Search {
  return { ...how, known: new Map() };
}

const MOST_LEVELS = 32;

/** Leaves out what either does. */
export function eitherOf(a: Without | undefined, b: Without | undefined): Without | undefined {
  return a && b ? (i, goal) => a(i, goal) || b(i, goal) : (a ?? b);
}

/** The instance of `tc` for a value of type `type` in `ctx`'s file, or why there is none. */
export function findInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  type: ts.Type,
  { without, useSite, others }: LookupOptions = {}
): Found | Failure {
  const found = lookUp(ctx, { typeclass: tc, type, others }, newSearch({ without, at: useSite }));
  return (isFound(found) && useSite && tooEarly(ctx, found, useSite)) || found;
}

/** What {@link findForArguments} found, or why it found nothing. */
export interface ForArguments {
  readonly found?: Found;
  /** What was left out in looking for `found`. */
  readonly without?: Without;
  /** One that was compared by all of its type arguments, and how to name it. */
  readonly whole?: ResolvedInstance;
  readonly reference?: () => ts.Expression;
  /** Two fit equally well, which has been reported, unless it was asked quietly. */
  readonly ambiguous?: true;
  /** Why nothing fits the first argument. */
  readonly failure?: Failure;
  /** The instances that would need a type annotation to be compared. */
  readonly unread?: readonly ScannedInstance[];
}

export interface ForArgumentsOptions {
  /** A constant of the file that isn't to be used: the one that the instance is for. */
  readonly exclude?: string;
  /** The type of the parameter to fill. */
  readonly target?: ts.Type;
  /** Only asks: `ambiguous` isn't reported. */
  readonly isQuiet?: boolean;
}

/** The second and later of the `wanted` types, if there are any. */
export function othersOf(
  ctx: MacroContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  target: ts.Type | undefined
): OtherTypes | undefined {
  if (wanted.length < 2) return undefined;
  const written = wanted.map(({ type }): WantedArgument => ({ type, by: "written" }));
  return {
    types: wanted.slice(1).map((w) => w.type),
    fitsOf: (instance, isWritten) => {
      const types = isWritten ? written : wanted;
      return instance.generic
        ? genericOtherFits(ctx.typeChecker, tc, instance, types)
        : otherFits(ctx, tc, instance, types, target);
    },
  };
}

/**
 * Is `own` only made of names and type parameters, as `Map<K, V[]>` is? Then {@link matchHead} can
 * tell whether it is another type. Not `output<S>`, which has to be worked out, or `{ v: K }`.
 */
function isWrittenOut(checker: ts.TypeChecker, own: ts.Type, params: readonly ts.Type[]): boolean {
  const all = (types: readonly ts.Type[]): boolean =>
    types.every((t) => t === own || isWrittenOut(checker, t, params));
  if (params.includes(own)) return true;
  if (own.flags & ts.TypeFlags.Instantiable) return false;
  if (own.isUnionOrIntersection()) return all(own.types);
  if (isTypeReference(own)) return all(checker.getTypeArguments(own));
  const { Interface, Class, Enum } = ts.SymbolFlags;
  const isNamed = !!own.symbol && !!(own.symbol.flags & (Interface | Class | Enum));
  return !(own.flags & ts.TypeFlags.Object) || isNamed;
}

/** Is `own` the same type whatever `params` stand for? */
function isWithoutParameters(
  checker: ts.TypeChecker,
  own: ts.Type,
  params: readonly ts.Type[]
): boolean {
  return isWrittenOut(checker, own, params) && !params.some((p) => hasParameter(checker, own, p));
}

/**
 * How well a generic instance fits the second and later of the `wanted` types: `K` of
 * `SetLike<Set<K>, K>`, with what the first type gives for `K`. Undefined if one doesn't fit.
 *
 * No type can be made from one with a parameter in it (type-matching.ts), so `K[]` is only
 * compared part by part. Where it is worked out (`output<S>`), or is asked for as a wider
 * object (`readonly string[]`), TypeScript has to check it.
 */
function genericOtherFits(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  instance: ScopeInstance,
  [first, ...others]: readonly WantedArgument[]
): readonly Fit[] | undefined {
  const { params } = headOf(instance);
  const bound = first.type && bindingsFor(checker, headOf(instance), first.type);
  if (!bound) return others.map(() => 1);
  let uses: readonly TypeParameterUses[] | undefined;
  const usesOf = (i: number) => () =>
    (uses ??= typeParameterUses(checker, tc, undefined, undefined))[i + 1];
  const fits = others.map((asked, i): Fit | undefined => {
    const own = instance.generic?.head.rest[i];
    if (!own) return 1;
    const known = bound.get(own) ?? (isWithoutParameters(checker, own, params) ? own : undefined);
    if (known) return otherFit(checker, [known], usesOf(i), asked);
    const { type, by } = asked;
    if (!type || !isWrittenOut(checker, own, params)) return 1;
    const isFor = (t: ts.Type): boolean => matchHead(checker, own, t, params, new Map(bound));
    if (isFor(type)) return 3;
    const { Object: ObjectType, Unknown } = ts.TypeFlags;
    const isWide = membersOf(type).some((t) => t.flags & (ObjectType | Unknown));
    return by !== "written" && isWide ? 1 : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}

/**
 * The instance of `tc` for all the types that it is applied to: `summon` and
 * `implicit()` both ask this. `types` are those to try for the first: `"a"` and
 * then `string` for an argument `"a"`. Last come the instances that have no
 * type to compare, only a tag that is more than a name.
 */
export function findForArguments(
  ctx: MacroContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  types: readonly ts.Type[],
  at: ts.Node,
  { exclude, target, isQuiet }: ForArgumentsOptions = {}
): ForArguments {
  const others = othersOf(ctx, tc, wanted, target);
  const without: Without = ({ place, resolved }) => place === 1 && resolved.exportName === exclude;
  let failure: Failure | undefined;
  for (const type of new Set(types)) {
    const found = findInstance(ctx, tc, type, { without, useSite: at, others });
    if (isFound(found)) return { found, without };
    failure = found;
    if (!isOnlyMissing(found)) return { failure };
  }
  const { found, ...other } = findInstanceForArguments(
    ctx,
    tc,
    wanted,
    at,
    target,
    exclude,
    isQuiet
  );
  return found ? { reference: found.reference, whole: found.resolved } : { failure, ...other };
}

/**
 * {@link findForArguments}, where the second and later types only choose between several instances.
 * One that fits the first type is used also if it isn't for the others: TypeScript, which has it in
 * the call, says what is wrong.
 */
export function findDeciding(
  ctx: MacroContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  types: readonly ts.Type[],
  at: ts.Node,
  how: ForArgumentsOptions
): ForArguments {
  const found = findForArguments(ctx, tc, wanted, types, at, how);
  if (found.found || found.whole || found.ambiguous) return found;
  const [first, ...others] = wanted;
  const open = others.map((other): WantedArgument => ({ ...other, type: undefined }));
  const any = findForArguments(ctx, tc, [first, ...open], types, at, how);
  return any.found || any.whole || any.ambiguous ? any : found;
}

/** {@link findInstance}, for what a derive needs too. `steps` is the way that led to `sought`. */
export function lookUp(
  ctx: MacroContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Found | Failure {
  const { known } = search;
  const all = known.get(sought.type) ?? [];
  const before = all.find((f) => sameTypeclassRef(f.sought.typeclass, sought.typeclass));
  if (before) return before;
  const found = lookUpNew(ctx, sought, search, steps);
  if (isFound(found)) known.set(sought.type, [...(known.get(sought.type) ?? []), found]);
  return found;
}

function lookUpNew(
  ctx: MacroContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[]
): Found | Failure {
  const { typeclass, type, others } = sought;
  const unending = unendingFailure(ctx, sought, steps);
  if (unending) return unending;
  const { without, at } = search;
  const fitting = fittingInstances(ctx, typeclass, goalOf(type), { without, others, at });
  if (fitting.length === 0) return nothingFits(ctx, sought, steps, at);
  const { best, tie } = choose(ctx, fitting);
  if (tie) return { why: "ambiguous", candidates: tie, covers: !isExactFit(best), sought, steps };
  return withNeeds(ctx, sought, best, search, steps);
}

/** `steps` came by `sought` before, or go on without an end. */
export function unendingFailure(
  { typeChecker: checker }: MacroContext,
  sought: InstanceType,
  steps: readonly Step[],
  /** The levels there were before `steps`. */
  levels = 0
): Failure | undefined {
  const isAgain = (s: Step): boolean =>
    sameTypeclassRef(s.sought.typeclass, sought.typeclass) &&
    isSameType(checker, s.sought.type, sought.type);
  if (steps.some(isAgain)) return { why: "loop", sought, steps };
  return steps.length + levels >= MOST_LEVELS ? { why: "endless", sought, steps } : undefined;
}

/** Why no instance fits `sought`. */
export function nothingFits(
  ctx: MacroContext,
  sought: InstanceType,
  steps: readonly Step[],
  at: ts.Node | undefined
): Failure {
  const end = unfollowedAlias(ctx, sought, at);
  if (end) return { why: "alias", end, sought, steps };
  const { typeclass, type } = sought;
  const hidden = poolsOf(ctx, typeclass).near.all.filter((i) => !isReadable(ctx, i.resolved, at));
  const [outOfReach] = exactOf(ctx, typeclass, goalOf(type), hidden)
    .map((f) => f.instance)
    .filter(({ resolved }) => resolved.forType === type);
  return { why: "missing", outOfReach, sought, steps };
}

/** The instance chosen for `sought`, with one for each parameter of a generic one. */
export function withNeeds(
  ctx: MacroContext,
  sought: InstanceType,
  fitting: Fitting,
  search: Search,
  steps: readonly Step[] = []
): Found | Failure {
  const { instance } = fitting;
  const { generic } = instance.resolved;
  const bound = generic && bindingsFor(ctx.typeChecker, headOf(instance.resolved), sought.type);
  const needs: Part[] = [];
  for (const wanted of generic?.needs ?? []) {
    const next = { typeclass: wanted.typeclass, type: bound!.get(wanted.type)! };
    const way = [...steps, { sought, by: instance, needs: next }];
    const need = lookUpPart(ctx, next, search, way);
    if (isFailure(need)) return need;
    needs.push(need);
  }
  return { ...fitting, sought, needs };
}

/** {@link lookUp}, for a requirement: what nothing fits, a derive may take apart. */
function lookUpPart(
  ctx: MacroContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Part | Failure {
  const found = lookUp(ctx, sought, search, steps);
  if (isFound(found) || found.why !== "missing" || found.sought !== sought) return found;
  const apart = search.takeApart?.(sought, steps) ?? found;
  return typeof apart === "function" ? { sought, apart } : apart;
}

/** The alias that ends the walk from the type, if an instance is for a use of it. */
function unfollowedAlias(
  ctx: MacroContext,
  { typeclass, type }: InstanceType,
  at: ts.Node | undefined
): ts.Symbol | undefined {
  const { typeChecker: checker } = ctx;
  const { end } = aliasUsesOf(checker, type);
  if (!end) return undefined;
  const isFor = ({ resolved }: PlacedInstance): boolean =>
    aliasUsesOf(checker, resolved.forType).uses.some((u) => u.symbol === end) &&
    isReadable(ctx, resolved, at);
  const { near, home } = poolsOf(ctx, typeclass);
  return near.all.some(isFor) || home().all.some(isFor) ? end : undefined;
}

/**
 * The first part of `found` that gets its value further down in the file, from
 * a `@derive` or as a constant, if `useSite` can run before that. Something
 * derived that was asked for itself is then only missing: `summon` and
 * `implicit()` derive a copy of it, as they did.
 */
function tooEarly(
  ctx: MacroContext,
  { sought, instance, needs }: Found,
  useSite: ts.Node,
  steps: readonly Step[] = [],
  seen = new Set<Found>()
): Failure | undefined {
  const { origin } = instance.resolved;
  const isHandWritten = isLocalConstant(ctx, instance);
  if (
    origin &&
    (isHandWritten || isComing(ctx, instance)) &&
    !companionAssignedBefore(useSite, origin, ctx.typeChecker, scanWarnings(ctx))
  ) {
    return isHandWritten || steps.length > 0
      ? { why: "early", by: instance, sought, steps }
      : { why: "missing", later: instance, sought, steps };
  }
  for (const need of needs) {
    if (isTakenApart(need) || seen.has(need)) continue;
    seen.add(need);
    const way = [...steps, { sought, by: instance, needs: need.sought }];
    const early = tooEarly(ctx, need, useSite, way, seen);
    if (early) return early;
  }
  return undefined;
}

/**
 * The second and later types of `found`, an instance that a function makes: `string` and `number`
 * of a `MapLike<Map<string, number>, string, number>`. Undefined for one that isn't known.
 */
export function otherTypesOf(
  { typeChecker: checker }: MacroContext,
  { instance: { resolved }, sought }: Found
): readonly (ts.Type | undefined)[] {
  if (!resolved.generic) return [];
  const { head, params } = resolved.generic;
  const bound = bindingsFor(checker, headOf(resolved), sought.type);
  return head.rest.map((own, i) => {
    const known = bound?.get(own);
    if (known) return known;
    if (isWithoutParameters(checker, own, params)) return own;
    const asked = sought.others?.types[i];
    return asked && asked.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any) ? undefined : asked;
  });
}

/** `eqSet(eqString)`, for a message. */
export function foundText(part: Pick<Found, "instance" | "needs"> | TakenApart): string {
  if (isTakenApart(part)) return "…";
  const { instance, needs } = part;
  const name = nameOf(instance);
  return instance.resolved.generic ? `${name}(${needs.map(foundText).join(", ")})` : name;
}

// ============================================================================
// Instances that don't serve, for a message
// ============================================================================

/** The instances for a union that the sought type is only a part of: `Eq<string | number>`, for a `string`. */
export function instancesForWhole(
  ctx: MacroContext,
  { typeclass: tc, type }: InstanceType,
  at?: ts.Node
): PlacedInstance[] {
  const { typeChecker: checker } = ctx;
  const { near, home } = poolsOf(ctx, tc);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return [];
  const parts = [type, checker.getBaseTypeOfLiteralType(type)];
  const all = [...near.all, ...home().all].filter(
    ({ resolved }) =>
      !resolved.generic &&
      !resolved.namesOnly &&
      parts.some((part) => isPartOfUnion(checker, part, resolved.forType)) &&
      isReadable(ctx, resolved, at)
  );
  return [...new Map(all.map((i) => [i.identity, i])).values()];
}

/**
 * What would be an instance for `sought`, and lacks only the tag: in the file,
 * in a module that it imports, or in the typeclass's package. For a message.
 */
export function untaggedInstances(ctx: MacroContext, sought: InstanceType): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const { typeclass: tc, type, others } = sought;
  const warn = scanWarnings(ctx);
  const scan = instanceScanner;
  const lacksTag = (i: ScannedInstance): boolean => !isAutomatic(i);
  const functionsOf = (module: ts.Symbol): ScannedInstance[] =>
    checker.getExportsOfModule(module).flatMap((exported) => {
      const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const decl = target.declarations?.find(ts.isFunctionDeclaration);
      return decl ? scan.scanFunction(checker, decl, exported.name, program, warn) : [];
    });
  const own = [
    ...scan.scanLocalFile(checker, sourceFile, program, warn),
    ...sourceFile.statements.flatMap((s) =>
      ts.isFunctionDeclaration(s) && s.name
        ? scan.scanFunction(checker, s, s.name.text, program, warn)
        : []
    ),
  ];
  const all = asScopeInstances(ctx, own.filter(lacksTag), tc, "local-scope");
  for (const { entry, module } of importedModules(ctx)) {
    const theirs = scan.scanModule(checker, module, entry.resolvedPath, program, warn);
    const scanned = [...theirs, ...functionsOf(module)].filter(lacksTag);
    all.push(...asScopeInstances(ctx, scanned, tc, "module-scan", entry));
  }
  for (const { specifier, file, module } of homeModules(ctx, tc)) {
    const theirs = scan.scanModule(checker, module, file.fileName, program, warn);
    const scanned = [...theirs, ...functionsOf(module)].filter(lacksTag);
    const importSpecifier = specifier;
    all.push(
      ...asScopeInstances(ctx, scanned, tc, "module-scan").map((i) => ({ ...i, importSpecifier }))
    );
  }
  const goal = goalOf(type);
  const found = new Map<ts.Node | string, PlacedInstance>();
  for (const instance of all.map((i) => placed(ctx, tc, i))) {
    const { origin, exportName } = instance.resolved;
    const { forType, generic } = instance.resolved;
    const serves =
      exactOf(ctx, tc, goal, [instance]).length > 0 ||
      (!generic && !!forType && isTypeMatch(checker, type, forType, warn));
    if (!serves || (others && !others.fitsOf(instance.resolved))) continue;
    if (!found.has(origin ?? exportName)) found.set(origin ?? exportName, instance);
  }
  return [...found.values()];
}

// ============================================================================
// An import that changes the answer
// ============================================================================

/** A part of a use that came with an import made for something else (TS9053). */
export interface BroughtIn {
  readonly found: Found;
  /** What it would be without all that came so. */
  readonly instead: Part;
  /** The instance that needs it, if the use didn't ask for it itself. */
  readonly parent?: Found;
}

/**
 * The parts of `found` that would be others without the exports that came with
 * an import made for something else. None for one that nothing would replace:
 * without the import, the code wouldn't compile. An instance that comes with
 * its own type (`eqColor` with `Color`) is expected: only another for that
 * very type counts then.
 */
export function broughtIn(
  ctx: MacroContext,
  found: Part,
  searchWithout: (without: Without) => Search,
  parent?: Found,
  seen = new Set<Part>()
): BroughtIn[] {
  if (isTakenApart(found) || seen.has(found)) return [];
  seen.add(found);
  const { sought, instance, needs } = found;
  const rest = needs.flatMap((need) => broughtIn(ctx, need, searchWithout, found, seen));
  if (instance.place !== 3) return rest;
  const goal = goalOf(sought.type);
  const isExpected = comesWithItsType(instance, goal);
  const instead = lookUpPart(ctx, sought, searchWithout(withoutBroughtIn(instance, goal)));
  const isOther =
    !isFailure(instead) &&
    (isTakenApart(instead)
      ? !isExpected
      : instead.instance.identity !== instance.identity && (!isExpected || isExactFit(instead)));
  return isOther ? [{ found, instead, parent }, ...rest] : rest;
}

/** Leaves out what came with an import made for something else, as `instance` did for `goal`. */
export function withoutBroughtIn(instance: PlacedInstance, goal: Goal): Without {
  const isExpected = comesWithItsType(instance, goal);
  const isSame = (other: Goal): boolean =>
    isExpected && (other === goal || (!!goal.type && other.type === goal.type));
  return (i, other) => i.place === 3 && (isSame(other) || !comesWithItsType(i, other));
}

/** Does the file that declares the instance declare the type it is for as well? */
export function comesWithItsType({ resolved }: PlacedInstance, { members, type }: Goal): boolean {
  const { origin, forType } = resolved;
  if (!origin) return false;
  const file = origin.getSourceFile();
  // Some of a union have lost the name it was written with; the instance's own type has it.
  return [...members, type ?? forType]
    .flatMap((t) => [t.aliasSymbol, t.symbol])
    .some((s) => s?.declarations?.some((d) => d.getSourceFile() === file));
}
