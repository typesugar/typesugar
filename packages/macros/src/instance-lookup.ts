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
  packageNameOfSourceFile,
  resolveModuleInProgram,
} from "@typesugar/core";
import {
  asScopeInstances,
  buildInstanceReferenceAt,
  companionAssignedBefore,
  findInstanceForArguments,
  importedModules,
  instancesInScope,
  isTypeMatch,
  isWorkingInstance,
  restArgumentsFit,
  scanWarnings,
  type ResolvedInstance,
  type ScopeInstance,
} from "./instance-resolver.js";
import {
  derivedTypeclassesOf,
  instanceScanner,
  isAutomatic,
  type ScannedInstance,
} from "./instance-scanner.js";
import type { InstanceType } from "./generic-instance.js";
import type { WantedArgument } from "./type-arguments.js";
import {
  aliasUsesOf,
  bindingsFor,
  coverOf,
  goalOf,
  isForType,
  isMoreSpecific,
  isSameType,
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

/**
 * The package that declares the typeclass, whose instances are defaults.
 * Undefined for a typeclass of the project's own: its instances are as near as
 * any other of the project.
 */
function homeOf({ sourceFile }: MacroContext, { symbol }: TypeclassRef): string | undefined {
  const declaring = symbol?.declarations?.[0]?.getSourceFile();
  const home = declaring && packageNameOfSourceFile(declaring);
  return home === packageNameOfSourceFile(sourceFile) ? undefined : home;
}

/** `resolved` with what decides between it and others. */
export function placed(
  ctx: MacroContext,
  tc: TypeclassRef,
  resolved: ScopeInstance
): PlacedInstance {
  const { origin, source, sourceModule, exportName } = resolved;
  const home = homeOf(ctx, tc);
  const isOfHome = (node: ts.Node | string | undefined): boolean => {
    const file = typeof node === "object" ? node.getSourceFile() : undefined;
    return !!home && !!file && packageNameOfSourceFile(file) === home;
  };
  let identity: ts.Node | string | undefined;
  const standing = (): ts.Node | string =>
    (identity ??= origin ? standsFor(ctx, tc, origin) : `${sourceModule}\0${exportName}`);
  return {
    resolved,
    place:
      source === "local-scope" ? 1 : source === "explicit-import" ? 2 : isOfHome(origin) ? 4 : 3,
    get identity() {
      return standing();
    },
    get isStd() {
      return isOfHome(standing());
    },
  };
}

// ============================================================================
// Which instances fit
// ============================================================================

export interface Fitting {
  readonly instance: PlacedInstance;
  readonly fit: Fit;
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

const pools = new WeakMap<ts.Program, Map<string, Pools>>();

function poolsOf(ctx: MacroContext, tc: TypeclassRef): Pools {
  const { program, sourceFile } = ctx;
  const byFile = getOrCreateWeak(pools, program, () => new Map<string, Pools>());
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

/** The companions that the file's `@derive` tags will make, and haven't yet. */
function comingCompanions(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const { typeChecker, sourceFile, program } = ctx;
  const made = instanceScanner.getSynthesized(program, sourceFile.fileName);
  const coming = instanceScanner
    .scanLocalDeriveCompanions(typeChecker, sourceFile, program, scanWarnings(ctx))
    .filter((i) => !made.some((m) => m.exportName === i.exportName));
  return asScopeInstances(coming, tc, "local-scope");
}

/** Will a `@derive` of the file make `instance`, later in this pass? */
function isComing({ sourceFile, program }: MacroContext, { resolved }: PlacedInstance): boolean {
  const { source, detectedVia, exportName } = resolved;
  return (
    source === "local-scope" &&
    detectedVia === "derived" &&
    !instanceScanner
      .getSynthesized(program, sourceFile.fileName)
      .some((made) => made.exportName === exportName)
  );
}

/** The typeclass's package, where the file can import it. */
function homeModule(
  ctx: MacroContext,
  tc: TypeclassRef
): { specifier: string; file: ts.SourceFile; module: ts.Symbol } | undefined {
  const specifier = homeOf(ctx, tc);
  const file = specifier && resolveModuleInProgram(ctx.program, specifier, ctx.sourceFile);
  const module = file && ctx.typeChecker.getSymbolAtLocation(file);
  return module ? { specifier, file, module } : undefined;
}

/** What the typeclass's package exports, for a file that doesn't import it. */
function homeInstances(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const home = homeModule(ctx, tc);
  const isImported = importedModules(ctx).some(
    ({ entry }) => entry.resolvedPath === home?.file.fileName
  );
  if (!home || isImported) return [];
  const { specifier, file, module } = home;
  const { typeChecker, program } = ctx;
  const warn = scanWarnings(ctx);
  const scanned = instanceScanner.scanModule(typeChecker, module, file.fileName, program, warn);
  return fromPackage(tc, specifier, scanned);
}

/** What the typeclass's package exports only as `TC.prettyNumber`: `export * as TC from "./instances"`. */
function namespacedInstances(ctx: MacroContext, tc: TypeclassRef): ScopeInstance[] {
  const home = homeModule(ctx, tc);
  if (!home) return [];
  const { specifier, file, module } = home;
  const { typeChecker, program } = ctx;
  const warn = scanWarnings(ctx);
  try {
    return fromPackage(
      tc,
      specifier,
      instanceScanner.scanNamespaceReexports(typeChecker, module, file.fileName, program, warn)
    );
  } catch (e) {
    ctx.reportWarning(
      ctx.sourceFile,
      `typesugar could not search ${specifier}'s namespace exports for a ${tc.name} ` +
        `instance (${e instanceof Error ? e.message : String(e)}); they were skipped.`
    );
    return [];
  }
}

function fromPackage(
  tc: TypeclassRef,
  importSpecifier: string,
  scanned: readonly ScannedInstance[]
): ScopeInstance[] {
  return asScopeInstances(scanned.filter(isAutomatic), tc, "module-scan").map((i) => ({
    ...i,
    importSpecifier,
  }));
}

/** `Money.Eq` of a type that the file has no name for. As far as the typeclass's package. */
function companionsOf(ctx: MacroContext, tc: TypeclassRef, type: ts.Type): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const symbols = new Set([type.aliasSymbol, type.symbol]);
  return [...symbols].flatMap((symbol) => {
    const file = symbol?.declarations?.[0]?.getSourceFile();
    if (!symbol || !file || file === sourceFile || !checker.getSymbolAtLocation(file)) return [];
    const warn = scanWarnings(ctx);
    const scanned = instanceScanner
      .scanCompanions(checker, symbol, file.fileName, program, warn)
      .filter((i) => isAutomatic(i) && i.exportName.startsWith(`${symbol.name}.`));
    const companions = asScopeInstances(scanned, tc, "module-scan");
    const from = companions.length > 0 && importOf(program, checker, sourceFile, symbol);
    if (!from) return [];
    return companions.map((i): PlacedInstance => {
      const exportName = from.name + i.exportName.slice(symbol.name.length);
      return {
        ...placed(ctx, tc, { ...i, exportName, importSpecifier: from.module }),
        place: 4,
      };
    });
  });
}

/** The instances of `pool` for `goal` itself. */
function exactOf(ctx: MacroContext, goal: Goal, pool: readonly PlacedInstance[]): Fitting[] {
  const { typeChecker: checker } = ctx;
  const fits = (instance: PlacedInstance): boolean => {
    const { forType, writtenType, generic } = instance.resolved;
    if (generic) {
      return !!goal.type && !!bindingsFor(checker, headOf(instance.resolved), goal.type);
    }
    const isFor = (t: ts.Type): boolean => isForType(checker, goal, t, scanWarnings(ctx));
    return isFor(forType) || (!!writtenType && isFor(writtenType));
  };
  return pool.filter(fits).map((instance) => ({ instance, fit: 3 }));
}

/** The instances of `pool` for a type that covers `goal`. */
function coveringOf(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  pool: readonly PlacedInstance[]
): Fitting[] {
  return pool.flatMap((instance) => {
    const { forType, generic } = instance.resolved;
    if (generic) return [];
    const fit = coverOf(ctx.typeChecker, tc, goal, forType, scanWarnings(ctx));
    return fit ? [{ instance, fit }] : [];
  });
}

/** What keeps an instance out of a lookup for `goal`. */
export type Without = (instance: PlacedInstance, goal: Goal) => boolean;

/** Where {@link fittingInstances} looks, and what it leaves out. */
export interface Where {
  readonly without?: Without;
  /** Not in the typeclass's package. */
  readonly nearOnly?: boolean;
}

/** The instances of `tc` that fit `goal`: only those for the type itself, if there are any. */
export function fittingInstances(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  { without, nearOnly = false }: Where = {}
): readonly Fitting[] {
  const { near, home, namespaced } = poolsOf(ctx, tc);
  const { type } = goal;
  const usable = (all: readonly Fitting[]): readonly Fitting[] =>
    all.filter(({ instance: i }) => !without?.(i, goal) && isWorkingInstance(ctx, i.resolved));
  const known = (all: Pool["exact"], find: () => readonly Fitting[]): readonly Fitting[] => {
    const found = (type && all.get(type)) ?? find();
    if (type) all.set(type, found);
    return found;
  };
  const inPools = (some: readonly Pool[]): readonly Fitting[] => {
    const exact = some.flatMap((p) => known(p.exact, () => exactOf(ctx, goal, p.all)));
    // Any other instance for the type itself is nearer than its own companion.
    const isSettled = usable(exact).some(
      ({ instance: { place, resolved } }) => place < 4 && !resolved.generic
    );
    const companions =
      isSettled || !type
        ? []
        : known(near.companions, () => exactOf(ctx, goal, companionsOf(ctx, tc, type)));
    const isExact = usable([...exact, ...companions]);
    if (isExact.length > 0) return isExact;
    return usable(some.flatMap((p) => known(p.covering, () => coveringOf(ctx, tc, goal, p.all))));
  };
  const found = inPools(nearOnly ? [near] : [near, home()]);
  if (found.length > 0 || nearOnly) return found;
  const own = usable(exactOf(ctx, goal, namespaced()));
  return own.length > 0 ? own : usable(coveringOf(ctx, tc, goal, namespaced()));
}

/**
 * The best match, then the nearest. With a `tie`, those are equally good and
 * equally near, and `best` is only the first.
 */
export function choose(
  { typeChecker: checker }: MacroContext,
  fitting: readonly Fitting[]
): { best: Fitting; tie?: readonly PlacedInstance[] } {
  const fit = Math.max(...fitting.map((f) => f.fit));
  const heads = new Map(fitting.map((f) => [f, headOf(f.instance.resolved)]));
  const isBeaten = (f: Fitting): boolean =>
    f.fit < fit ||
    (!!f.instance.resolved.generic &&
      fitting.some((o) => o !== f && isMoreSpecific(checker, heads.get(o)!, heads.get(f)!)));
  const matching = fitting.filter((f) => !isBeaten(f));
  const place = Math.min(...matching.map((f) => f.instance.place));
  const nearest = matching.filter((f) => f.instance.place === place);
  if (nearest.length === 1) return { best: nearest[0] };
  // One declaration that comes through two imports is one instance.
  const apart = new Map<ts.Node | string, Fitting>();
  for (const f of nearest) if (!apart.has(f.instance.identity)) apart.set(f.instance.identity, f);
  const tie = apart.size > 1 ? [...apart.values()].map((f) => f.instance) : undefined;
  return { best: nearest[0], tie };
}

// ============================================================================
// An instance, and those that it needs
// ============================================================================

/** The instance that a use gets, with one for each parameter of a generic one. */
export interface Found {
  readonly sought: InstanceType;
  readonly instance: PlacedInstance;
  readonly fit: Fit;
  readonly needs: readonly Found[];
}

/** A generic instance that was chosen on the way to what failed. */
export interface Step {
  readonly sought: InstanceType;
  readonly by: PlacedInstance;
  readonly needs: InstanceType;
}

type Reason =
  | { readonly why: "missing" }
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

export interface LookupOptions {
  /** A constant of the file that isn't to be used: the one that the instance is for. */
  readonly exclude?: string;
  /** Where the instance is read, if that is where it is written. */
  readonly useSite?: ts.Node;
}

const MOST_LEVELS = 32;

/** The instance of `tc` for a value of type `type` in `ctx`'s file, or why there is none. */
export function findInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  type: ts.Type,
  { exclude, useSite }: LookupOptions = {}
): Found | Failure {
  const without: Without = ({ place, resolved }) => place === 1 && resolved.exportName === exclude;
  const found = resolve(
    ctx,
    { typeclass: tc, type },
    { without: exclude ? without : () => false, known: new Map() }
  );
  return (isFound(found) && useSite && tooEarly(ctx, found, useSite)) || found;
}

/** What {@link findForArguments} found, or why it found nothing. */
export interface ForArguments {
  readonly found?: Found;
  /** For one that was compared by all of its type arguments: how to name it. */
  readonly reference?: () => ts.Expression;
  /** Two fit equally well, which has been reported. */
  readonly ambiguous?: true;
  /** Why nothing fits the first argument. */
  readonly failure?: Failure;
  /** The instances that would need a type annotation to be compared. */
  readonly unread?: readonly ScannedInstance[];
}

/**
 * The instance of `tc` for all the types that it is applied to: `summon` and
 * `implicit()` both ask this. The whole of `Conv<number, string>` comes before
 * a match by its first type, which is all that {@link findInstance} compares.
 * `types` are those to try for the first: `"a"` and then `string` for an
 * argument `"a"`.
 */
export function findForArguments(
  ctx: MacroContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  types: readonly ts.Type[],
  at: ts.Node,
  { exclude, target }: { readonly exclude?: string; readonly target?: ts.Type } = {}
): ForArguments {
  const rest = wanted.slice(1);
  const whole = () => findInstanceForArguments(ctx, tc, wanted, at, target, exclude);
  let unread: readonly ScannedInstance[] = [];
  if (rest.length > 0) {
    const { found, ...other } = whole();
    if (found) return { reference: found.reference };
    if (other.ambiguous) return other;
    unread = other.unread;
  }
  let failure: Failure | undefined;
  for (const type of new Set(types)) {
    const found = findInstance(ctx, tc, type, { exclude, useSite: at });
    if (isFound(found)) {
      if (restArgumentsFit(ctx, tc, found.instance.resolved, rest, target)) return { found };
      continue;
    }
    failure = found;
    if (!isOnlyMissing(found)) return { failure, unread };
  }
  if (rest.length > 0) return { failure, unread };
  const { found, ...other } = whole();
  return found ? { reference: found.reference } : { failure, ...other };
}

/** How the lookup for one use is made. */
interface Search {
  readonly without: Without;
  /** What it has found so far, by the type: `Map<T, T>` needs an `Eq<T>` twice. */
  readonly known: Map<ts.Type, Found[]>;
}

/** The instance for `sought`, and those it needs. `steps` is the way that led to `sought`. */
function resolve(
  ctx: MacroContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Found | Failure {
  const { known } = search;
  const all = known.get(sought.type) ?? [];
  const before = all.find((f) => sameTypeclassRef(f.sought.typeclass, sought.typeclass));
  if (before) return before;
  const found = resolveNew(ctx, sought, search, steps);
  if (isFound(found)) known.set(sought.type, [...(known.get(sought.type) ?? []), found]);
  return found;
}

function resolveNew(
  ctx: MacroContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[]
): Found | Failure {
  const { typeChecker: checker } = ctx;
  const { typeclass, type } = sought;
  const isAgain = (s: Step): boolean =>
    sameTypeclassRef(s.sought.typeclass, typeclass) && isSameType(checker, s.sought.type, type);
  if (steps.some(isAgain)) return { why: "loop", sought, steps };
  if (steps.length >= MOST_LEVELS) return { why: "endless", sought, steps };

  const fitting = fittingInstances(ctx, typeclass, goalOf(type), search);
  if (fitting.length === 0) {
    const end = unfollowedAlias(ctx, sought);
    return end ? { why: "alias", end, sought, steps } : { why: "missing", sought, steps };
  }
  const { best, tie } = choose(ctx, fitting);
  if (tie) return { why: "ambiguous", candidates: tie, covers: best.fit < 3, sought, steps };

  const { instance, fit } = best;
  const { generic } = instance.resolved;
  const bound = generic && bindingsFor(checker, headOf(instance.resolved), type);
  const needs: Found[] = [];
  for (const need of generic?.needs ?? []) {
    const next = { typeclass: need.typeclass, type: bound!.get(need.type)! };
    const found = resolve(ctx, next, search, [...steps, { sought, by: instance, needs: next }]);
    if (!isFound(found)) return found;
    needs.push(found);
  }
  return { sought, instance, fit, needs };
}

/** The alias that ends the walk from the type, if an instance is for a use of it. */
function unfollowedAlias(ctx: MacroContext, { typeclass, type }: InstanceType) {
  const { typeChecker: checker } = ctx;
  const { end } = aliasUsesOf(checker, type);
  if (!end) return undefined;
  const isFor = ({ resolved }: PlacedInstance): boolean =>
    aliasUsesOf(checker, resolved.forType).uses.some((u) => u.symbol === end);
  const { near, home } = poolsOf(ctx, typeclass);
  return near.all.some(isFor) || home().all.some(isFor) ? end : undefined;
}

/**
 * The first part of `found` that a `@derive` further down makes, if `useSite`
 * can run before that. The instance itself is then only missing: `summon` and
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
  if (
    origin &&
    isComing(ctx, instance) &&
    !companionAssignedBefore(useSite, origin, ctx.typeChecker, scanWarnings(ctx))
  ) {
    return steps.length > 0
      ? { why: "early", by: instance, sought, steps }
      : { why: "missing", sought, steps };
  }
  for (const need of needs) {
    if (seen.has(need)) continue;
    seen.add(need);
    const way = [...steps, { sought, by: instance, needs: need.sought }];
    const early = tooEarly(ctx, need, useSite, way, seen);
    if (early) return early;
  }
  return undefined;
}

/** The expression for `found`, to emit at `at`: `eqSet(eqString)`. */
export function buildFound(ctx: MacroContext, found: Found, at: ts.Node): ts.Expression {
  const { resolved } = found.instance;
  const instance = buildInstanceReferenceAt(ctx, resolved, at);
  if (!resolved.generic) return instance;
  const parts = found.needs.map((need) => buildFound(ctx, need, at));
  return ctx.factory.createCallExpression(instance, undefined, parts);
}

/** {@link buildFound} as text, for a message. */
export function foundText({ instance, needs }: Found): string {
  const name = nameOf(instance);
  return instance.resolved.generic ? `${name}(${needs.map(foundText).join(", ")})` : name;
}

// ============================================================================
// Values without a tag
// ============================================================================

/**
 * What would be an instance for `sought`, and lacks only the tag: in the file,
 * in a module that it imports, or in the typeclass's package. For a message.
 */
export function untaggedInstances(ctx: MacroContext, sought: InstanceType): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const { typeclass: tc, type } = sought;
  const warn = scanWarnings(ctx);
  const scan = instanceScanner;
  const lacksTag = (i: ScannedInstance): boolean => !isAutomatic(i);
  const functionsOf = (module: ts.Symbol): ScannedInstance[] =>
    checker.getExportsOfModule(module).flatMap((exported) => {
      const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const decl = target.declarations?.find(ts.isFunctionDeclaration);
      return decl ? scan.scanUntaggedFunction(checker, decl, exported.name, program, warn) : [];
    });
  const own = [
    ...scan.scanLocalFile(checker, sourceFile, program, warn),
    ...sourceFile.statements.flatMap((s) =>
      ts.isFunctionDeclaration(s) && s.name
        ? scan.scanUntaggedFunction(checker, s, s.name.text, program, warn)
        : []
    ),
  ];
  const all = asScopeInstances(own.filter(lacksTag), tc, "local-scope");
  for (const { entry, module } of importedModules(ctx)) {
    const theirs = scan.scanModule(checker, module, entry.resolvedPath, program, warn);
    const scanned = [...theirs, ...functionsOf(module)].filter(lacksTag);
    all.push(...asScopeInstances(scanned, tc, "module-scan", entry));
  }
  const home = homeModule(ctx, tc);
  if (home) {
    const { specifier, file, module } = home;
    const theirs = scan.scanModule(checker, module, file.fileName, program, warn);
    const scanned = [...theirs, ...functionsOf(module)].filter(lacksTag);
    const importSpecifier = specifier;
    all.push(
      ...asScopeInstances(scanned, tc, "module-scan").map((i) => ({ ...i, importSpecifier }))
    );
  }
  const goal = goalOf(type);
  const found = new Map<ts.Node | string, PlacedInstance>();
  for (const instance of all.map((i) => placed(ctx, tc, i))) {
    const { origin, exportName } = instance.resolved;
    const { forType, generic } = instance.resolved;
    const serves =
      exactOf(ctx, goal, [instance]).length > 0 ||
      (!generic && !!forType && isTypeMatch(checker, type, forType, warn));
    if (!serves) continue;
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
  readonly instead: Found;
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
  found: Found,
  parent?: Found,
  seen = new Set<Found>()
): BroughtIn[] {
  if (seen.has(found)) return [];
  seen.add(found);
  const { sought, instance, needs } = found;
  const rest = needs.flatMap((need) => broughtIn(ctx, need, found, seen));
  if (instance.place !== 3) return rest;
  const goal = goalOf(sought.type);
  const isExpected = comesWithItsType(instance, goal);
  const isSame = (other: Goal): boolean => isExpected && other.type === sought.type;
  const without: Without = (i, other) =>
    i.place === 3 && (isSame(other) || !comesWithItsType(i, other));
  const instead = resolve(ctx, sought, { without, known: new Map() });
  const isOther =
    isFound(instead) &&
    instead.instance.identity !== instance.identity &&
    (!isExpected || instead.fit === 3);
  return isOther ? [{ found, instead, parent }, ...rest] : rest;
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
