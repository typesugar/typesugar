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
import type { AskingContext } from "./instance-resolver.js";
import type { MacroContext } from "@typesugar/core";
import {
  aliased,
  declaringFiles,
  exportedAs,
  getOrCreateWeak,
  importOf,
  packageNameOfSourceFile,
} from "@typesugar/core";
import {
  asScopeInstances,
  companionAssignedBefore,
  declaringPackage,
  findInstanceForArguments,
  homeModules,
  homeOf,
  importedModules,
  instancesInScope,
  isNamedOnly,
  isReadable,
  isWorkingInstance,
  originKey,
  otherFits,
  firstOfEach,
  homeExports,
  homeNamespaces,
  scanWarnings,
  type ByAllArguments,
  type ForArgumentsOptions,
  type NoneRead,
  type ResolvedInstance,
  type ScopeInstance,
} from "./instance-resolver.js";
import {
  derivedTypeclassesOf,
  instanceScanner,
  isAutomatic,
  isExportedAsType,
  type ScannedInstance,
} from "./instance-scanner.js";
import type { InstanceType, OtherTypes } from "./generic-instance.js";
import { genericOtherFits, knownType } from "./later-types.js";
import { keptBy } from "./supposed.js";
import type { WantedArgument } from "./type-arguments.js";
import { isTypeDeclaration } from "./type-declarations.js";
import { aliasUsesOf, isSameType, withoutThis } from "./same-type.js";
import {
  type Bindings,
  bindingsFor,
  boundOf,
  coverOf,
  COVERS,
  EXACT,
  type Fit,
  type Goal,
  goalOf,
  type InstanceHead,
  isDeclaredNarrower,
  isForBound,
  isForType,
  isPartOfUnion,
  typesToTry,
} from "./type-matching.js";
import { sameTypeclassRef, typeclassCacheKey, type TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// Instances, and how near they are
// ============================================================================

/**
 * 1: the file. 2: imported by name ({@link isNamedByImport}). 3: another export of a module that the
 * file imports. 4: the typeclass's package.
 */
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
function standsFor(ctx: AskingContext, tc: TypeclassRef, node: ts.Node, depth = 0): ts.Node {
  const { typeChecker: checker, program } = ctx;
  const value = ts.isVariableDeclaration(node) ? node.initializer : undefined;
  if (!value || depth > 20) return node;
  if (!ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return node;
  const target = (n: ts.Node) => aliased(checker, checker.getSymbolAtLocation(n));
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
function typeNamed({ typeChecker: checker }: AskingContext, node: ts.Node): ts.Symbol | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  const meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Alias;
  return aliased(checker, checker.resolveName(node.text, node, meaning, false));
}

function isOfPackage(node: ts.Node | string | undefined, name: string | undefined): boolean {
  const file = typeof node === "object" ? node.getSourceFile() : undefined;
  return !!name && !!file && packageNameOfSourceFile(file) === name;
}

function placeIn(ctx: AskingContext, tc: TypeclassRef, resolved: ScopeInstance): Place {
  const { source, origin } = resolved;
  if (source === "local-scope") return 1;
  if (source === "explicit-import" && isNamedByImport(ctx, resolved)) return 2;
  return isOfPackage(origin, homeOf(ctx, tc)) ? 4 : 3;
}

/**
 * Does the import name the instance itself, or the type that it is for, whose companion it is
 * (`Money` for `Money.Eq`, `Option` for an `Option.functor`)? An import of the typeclass `Get`
 * names no `Get.string`, nor does one of a namespace `Instances` what is in it.
 */
export function isNamedByImport(
  { typeChecker: checker }: AskingContext,
  { exportName, origin, forType }: ScopeInstance
): boolean {
  const [, ...members] = exportName.split(".");
  if (members.length === 0) return true;
  if (members.length > 1 || !origin) return false;
  if (isTypeDeclaration(origin)) return true; // It derives the instance.
  const holder = ts.findAncestor(origin, ts.isModuleDeclaration);
  // `interface OptionF extends TypeFunction { _: Option<this["__kind__"]> }`
  const made = forType?.getProperty("__kind__") && forType.getProperty("_");
  return [forType, made && checker.getTypeOfSymbol(made)]
    .flatMap((type) => [type?.aliasSymbol, type?.symbol])
    .some((symbol) => !!holder && !!symbol?.declarations?.includes(holder));
}

/** `resolved` with what decides between it and others. */
export function placed(
  ctx: AskingContext,
  tc: TypeclassRef,
  resolved: ScopeInstance,
  place = placeIn(ctx, tc, resolved)
): PlacedInstance {
  const { origin } = resolved;
  let identity: ts.Node | string | undefined;
  const standing = (): ts.Node | string =>
    (identity ??= origin ? standsFor(ctx, tc, origin) : originKey(resolved));
  return {
    resolved,
    typeclass: tc,
    place,
    get identity() {
      return standing();
    },
    get isStd() {
      const by = standing();
      const isOfThisFile = typeof by === "object" && by.getSourceFile() === ctx.sourceFile;
      return !isOfThisFile && isOfPackage(by, declaringPackage(tc));
    },
  };
}

/** What another lookup found, as the file has it. */
export function placedAs(
  ctx: MacroContext,
  tc: TypeclassRef,
  resolved: ResolvedInstance
): PlacedInstance {
  const { origin, exportName, forType, declaredFor = forType } = resolved;
  const own = poolsOf(ctx, tc).near.all.find(
    (i) => i.resolved.origin === origin && i.resolved.exportName === exportName
  );
  if (own) return own;
  // What the file doesn't have, such as a constant of a function, lacks the tag. That lookup
  // gives the type that was asked for as `forType`.
  return placed(ctx, tc, { detectedVia: "type-annotation", ...resolved, forType: declaredFor });
}

// ============================================================================
// Which instances fit
// ============================================================================

export interface Fitting {
  readonly instance: PlacedInstance;
  readonly fit: Fit;
  /** What the type parameters of a generic instance stand for. */
  readonly bound?: Bindings;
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
function isExactFit(fits: Fits): boolean {
  return fitsOf(fits).every((fit) => fit === EXACT);
}

/** Some instances of one typeclass, and which of them fit the types asked for so far. */
interface Pool {
  readonly all: readonly PlacedInstance[];
  readonly exact: Map<ts.Type, readonly Fitting[]>;
  readonly covering: Map<ts.Type, readonly Fitting[]>;
}

/** The instances of one typeclass that a file has. */
interface Pools {
  /** How many companions this pass had made when `near` was read. */
  readonly made: number;
  /** The file's own, and what its imports have. */
  readonly near: Pool;
  /** The typeclass's package, read when it is first asked for. */
  readonly home: () => Pool;
  /** {@link companionsOf} a type that fit it. */
  readonly companions: Map<ts.Type, readonly Fitting[]>;
}

const pools = new WeakMap<object, Map<string, Pools>>();

function poolsOf(ctx: AskingContext, tc: TypeclassRef): Pools {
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
  });
  let home: Pool | undefined;
  const read: Pools = {
    made,
    near: pool([...instancesInScope(ctx, tc), ...comingCompanions(ctx, tc)]),
    home: known?.home ?? (() => (home ??= pool(homeInstances(ctx, tc)))),
    companions: known?.companions ?? new Map(),
  };
  byFile.set(key, read);
  return read;
}

/**
 * Has the file an instance of `tc` for any type, its own or imported, or `type` one in its companion?
 * Not one that only the typeclass's package has.
 */
export function hasInstanceOf(ctx: AskingContext, tc: TypeclassRef, type: ts.Type): boolean {
  return poolsOf(ctx, tc).near.all.length > 0 || companionsOf(ctx, tc, type).length > 0;
}

// remove-in 0.7.0: this, with TS9054
/** The instance of the file that `declaration` is, by whatever name the file has it. */
export function instanceDeclaredAt(
  ctx: MacroContext,
  tc: TypeclassRef,
  declaration: ts.VariableDeclaration
): PlacedInstance | undefined {
  return poolsOf(ctx, tc).near.all.find((i) => i.resolved.origin === declaration);
}

// remove-in 0.7.0: this, with TS9054
/**
 * Had the file no instance of `tc` that was nearer to 0.5 than `instance`, for whatever type? To 0.5,
 * an import of `Get` named `Get.string` too ({@link isNamedByImport}).
 */
export function isNearest(ctx: MacroContext, tc: TypeclassRef, instance: PlacedInstance): boolean {
  const { all } = poolsOf(ctx, tc).near;
  const wasNamed = (i: PlacedInstance): boolean =>
    i !== instance && instance.place > 1 && i.place > 2 && i.resolved.source === "explicit-import";
  return !all.some((i) => (i.place < instance.place || wasNamed(i)) && !i.resolved.generic);
}

/** The companions that the file's `@derive` tags will make, and haven't yet: in its functions too. */
function comingCompanions(ctx: AskingContext, tc: TypeclassRef): ScopeInstance[] {
  const { typeChecker, sourceFile, program } = ctx;
  const coming = instanceScanner
    .scanDeriveCompanions(typeChecker, sourceFile, program, scanWarnings(ctx))
    .filter((i) => !isMade(ctx, i));
  return asScopeInstances(ctx, coming, tc, "local-scope");
}

/** Has this pass made the companion? Two functions can each have a type of one name. */
function isMade(
  { sourceFile, program }: AskingContext,
  { exportName, origin }: Pick<ScannedInstance, "exportName" | "origin">
): boolean {
  return instanceScanner
    .getSynthesized(program, sourceFile.fileName)
    .some((made) => made.exportName === exportName && made.origin === origin);
}

/** Will a `@derive` of the file make `instance`, later in this pass? */
function isComing(ctx: AskingContext, { resolved }: PlacedInstance): boolean {
  const { source, detectedVia } = resolved;
  return source === "local-scope" && detectedVia === "derived" && !isMade(ctx, resolved);
}

/** Is it a constant of the file, which has no value until the file gets there? */
function isLocalConstant(
  { sourceFile }: AskingContext,
  { resolved: { source, origin } }: PlacedInstance
): boolean {
  return (
    source === "local-scope" &&
    origin?.getSourceFile() === sourceFile &&
    ts.isVariableDeclaration(origin) &&
    !(ts.getCombinedModifierFlags(origin) & ts.ModifierFlags.Ambient)
  );
}

/**
 * What the typeclass's package exports, also as `TC.prettyNumber`, and no import of the file
 * brings. Only what it declares itself: an `/instances` entry can have others.
 */
function homeInstances(ctx: AskingContext, tc: TypeclassRef): ScopeInstance[] {
  return homeModules(ctx, tc)
    .flatMap((home) => {
      const all = [...homeExports(ctx, home, tc), ...homeNamespaces(ctx, home, tc)];
      return asScopeInstances(ctx, all.filter(isAutomatic), tc, "module-scan", home);
    })
    .filter((i) => placed(ctx, tc, i).place === 4);
}

/**
 * `Money.Eq` of a type that the file has no name for, as far as the typeclass's package. Without a
 * module to import it from, if there is none: {@link isReadable} says that it can't be used.
 */
function companionsOf(ctx: AskingContext, tc: TypeclassRef, type: ts.Type): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const symbols = new Set([type.aliasSymbol, type.symbol]);
  return [...symbols].flatMap((symbol) => {
    const file = symbol && declaringFiles(symbol)[0];
    if (!symbol || !file || file === sourceFile || !checker.getSymbolAtLocation(file)) return [];
    const warn = scanWarnings(ctx);
    const scanned = instanceScanner
      .scanCompanions(checker, symbol, file.fileName, program, warn, tc)
      .filter((i) => isAutomatic(i) && i.exportName.includes("."));
    const companions = asScopeInstances(ctx, scanned, tc, "module-scan");
    const from = companions.length > 0 ? importOfType(ctx, symbol) : undefined;
    return companions.map((i) => {
      if (!from) return placed(ctx, tc, i, 4);
      const exportName = from.name + i.exportName.slice(i.exportName.indexOf("."));
      return placed(ctx, tc, { ...i, exportName, importSpecifier: from.module }, 4);
    });
  });
}

/** What the file can import `type` by, as a value: `Money`, or `Bank.Money` for one in a namespace. */
function importOfType(
  ctx: AskingContext,
  type: ts.Symbol
): { readonly module: string; readonly name: string } | undefined {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const nameOf = (exported: ts.Symbol): string | undefined =>
    isExportedAsType(checker, exported) ? undefined : exported.name;
  const parent = type.declarations?.[0].parent;
  const outer = parent && ts.isModuleBlock(parent) ? parent.parent : parent;
  // Not `declare module "bank"`, which is the module itself.
  if (!outer || !ts.isModuleDeclaration(outer) || !ts.isIdentifier(outer.name)) {
    return importOf(program, checker, sourceFile, type, nameOf);
  }
  const namespace = checker.getSymbolAtLocation(outer.name);
  const name = namespace && exportedAs(checker, namespace, type, nameOf);
  const from = name && importOfType(ctx, namespace);
  return from ? { module: from.module, name: `${from.name}.${name}` } : undefined;
}

/** The instances of `pool` for `goal` itself. */
function exactOf(
  ctx: AskingContext,
  tc: TypeclassRef,
  goal: Goal,
  pool: readonly PlacedInstance[]
): Fitting[] {
  const { typeChecker: checker } = ctx;
  const { type } = goal;
  return pool.flatMap((instance): Fitting[] => {
    const { forType, writtenType, generic, namesOnly } = instance.resolved;
    if (generic) {
      const head = headOf(instance.resolved);
      const bound = type && !isForBound(head) && bindingsFor(checker, head, type);
      return bound ? [{ instance, fit: EXACT, bound }] : [];
    }
    const isFor = (t: ts.Type): boolean => isForType(checker, goal, t, scanWarnings(ctx));
    const fits = namesOnly
      ? !!type && isNamedOnly(ctx, tc, instance.resolved, 0, type)
      : isFor(forType) || (!!writtenType && isFor(writtenType));
    return fits ? [{ instance, fit: EXACT }] : [];
  });
}

/** The instances of `pool` for a type or a bound that covers `goal`. */
function coveringOf(
  ctx: AskingContext,
  tc: TypeclassRef,
  goal: Goal,
  pool: readonly PlacedInstance[]
): Fitting[] {
  const { typeChecker: checker } = ctx;
  // `null` does without `strictNullChecks`. None of these says anything about the value.
  const { Any, Never, Null, Undefined } = ts.TypeFlags;
  const meetsAnyBound = !!goal.type && (goal.type.flags & (Any | Never | Null | Undefined)) !== 0;
  const type = meetsAnyBound ? undefined : goal.type;
  return pool.flatMap((instance): Fitting[] => {
    const { forType, generic, namesOnly } = instance.resolved;
    if (namesOnly) return [];
    if (generic) {
      const head = headOf(instance.resolved);
      const bound = type && isForBound(head) && bindingsFor(checker, head, type);
      return bound ? [{ instance, fit: COVERS, bound }] : [];
    }
    return coverOf(checker, tc, goal, forType, scanWarnings(ctx))
      ? [{ instance, fit: COVERS }]
      : [];
  });
}

/** `instance` with how well it fits `sought`, if it does. */
export function fittingFor(
  ctx: AskingContext,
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
    const otherFits = others.fitsOf(f);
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
  ctx: AskingContext,
  tc: TypeclassRef,
  goal: Goal,
  { without, nearOnly = false, others, at }: Where = {}
): readonly Fitting[] {
  const { near, home, companions: byType } = poolsOf(ctx, tc);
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
        : known(byType, () => exactOf(ctx, tc, goal, companionsOf(ctx, tc, type)));
    const isExact = usable([...exact, ...companions]);
    if (isExact.length > 0 && !others) return isExact;
    const covering = some.flatMap((p) => known(p.covering, () => coveringOf(ctx, tc, goal, p.all)));
    return [...isExact, ...usable(covering)];
  };
  return inPools(nearOnly ? [near] : [near, home()]);
}

/** What says which of several instances is used. */
export interface Match extends Fits {
  /** What it is for: its type, or the bound that its types meet. */
  readonly forType: ts.Type;
  readonly isAlsoFor: (type: ts.Type) => boolean;
  /** {@link isDeclaredNarrower}: decides between two that are each also for the other's type. */
  readonly isUnder?: (type: ts.Type) => boolean;
  readonly place: Place;
  readonly identity: ts.Node | string;
}

export function matchOf(ctx: AskingContext, { instance, fit, otherFits }: Fitting): Match {
  const { resolved, typeclass, place, identity } = instance;
  const head = headOf(resolved);
  const bound = isForBound(head) ? boundOf(ctx.typeChecker, head.type) : undefined;
  const forType = bound ?? head.type;
  return {
    fit,
    otherFits,
    forType,
    isAlsoFor: (type) => fittingFor(ctx, { typeclass, type }, instance) !== undefined,
    isUnder: (type) => isDeclaredNarrower(ctx.typeChecker, forType, type),
    place,
    identity,
  };
}

/**
 * Is `a` more specific than `b`? `b` serves what `a` is for too, and not the reverse: `Eq<Pair<A,
 * string>>` against `Eq<Pair<A, B>>`, and `Eq<S>` for each `S extends UserId` against `Eq<string>`.
 */
function isMoreSpecific(a: Match, b: Match): boolean {
  return b.isAlsoFor(a.forType) && (!a.isAlsoFor(b.forType) || !!a.isUnder?.(b.forType));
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
  const unbeaten = matches.filter((m) => !isBeaten(m));
  // With `any` in their bounds, three can each beat the next.
  const matching = unbeaten.length > 0 ? unbeaten : matches;
  const place = Math.min(...matching.map((m) => m.place));
  const nearest = matching.filter((m) => m.place === place);
  // One declaration that comes through two imports is one instance.
  return firstOfEach(nearest, (m) => m.identity).map((m) => m.one);
}

/** {@link bestOf} the instances of one typeclass. With a `tie`, `best` is only the first. */
export function choose(
  ctx: AskingContext,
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

/** The {@link Failure} for instances that fit equally well: TS9052. */
export type Ambiguity = Extract<Failure, { readonly why: "ambiguous" }>;

export function isFound(result: Found | Failure): result is Found {
  return "needs" in result;
}

/** Could deriving the type give what `failure` didn't find? Not if something was found, and can't be used. */
export function isOnlyMissing({ why, steps }: Failure): boolean {
  return why === "missing" && steps.length === 0;
}

export function isFailure(result: Fitting | Part | Failure): result is Failure {
  return "why" in result;
}

/** How a lookup is made. */
export interface Search {
  /** What isn't to be used. */
  readonly without?: Without;
  /** What the instance is used in: see {@link isReadable} and {@link tooEarly}. */
  readonly at?: ts.Node;
  /** How many steps led to this lookup, besides those that it is told of. */
  readonly levels?: number;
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

/** The instance for `sought` in `ctx`'s file, or why there is none. */
export function findInstance(
  ctx: AskingContext,
  sought: InstanceType,
  how: Pick<Search, "without" | "at"> = {}
): Found | Failure {
  const found = lookUp(ctx, sought, newSearch(how));
  return (isFound(found) && how.at && tooEarly(ctx, found, how.at)) || found;
}

/** What {@link findForArguments} found, or why it found nothing. */
export type ForArguments =
  /** `without`: what was left out in looking for it. */
  | { readonly kind: "found"; readonly found: Found; readonly without: Without }
  | Exclude<ByAllArguments, NoneRead>
  | NotFound;

/** Why nothing fits the first argument. */
export interface NotFound extends NoneRead {
  readonly failure: Failure;
}

/** The second and later of the `wanted` types, if there are any. */
export function othersOf(
  ctx: AskingContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  target: ts.Type | undefined
): OtherTypes | undefined {
  if (wanted.length < 2) return undefined;
  const written = wanted.map(
    ({ type }): WantedArgument => ({ type, by: "written", unchecked: true })
  );
  return {
    types: wanted.slice(1).map((w) => w.type),
    fitsOf: ({ instance: { resolved }, bound }, isWritten) => {
      const types = isWritten ? written : wanted;
      return resolved.generic && bound
        ? genericOtherFits(ctx.typeChecker, tc, resolved.generic, bound, types.slice(1))
        : otherFits(ctx, tc, resolved, types, target);
    },
  };
}

/**
 * The instance of `tc` for all the types that it is applied to: `summon` and
 * `implicit()` both ask this. `types` are those to try for the first: `"a"` and
 * then `string` for an argument `"a"`. Last come the instances that have no
 * type to compare, only a tag that is more than a name.
 */
export function findForArguments(
  ctx: AskingContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  types: readonly ts.Type[],
  at: ts.Node,
  { exclude, target }: ForArgumentsOptions = {}
): ForArguments {
  const others = othersOf(ctx, tc, wanted, target);
  const without: Without = ({ place, resolved }) => place === 1 && resolved.exportName === exclude;
  let failure: Failure | undefined;
  for (const type of types) {
    const found = findInstance(ctx, { typeclass: tc, type, others }, { without, at });
    if (isFound(found)) return { kind: "found", found, without };
    if (!isOnlyMissing(found)) return { kind: "none", failure: found, unread: [] };
    failure = found;
  }
  const byAll = findInstanceForArguments(ctx, tc, wanted, { target, exclude });
  return byAll.kind === "none" ? { ...byAll, failure: failure! } : byAll;
}

/**
 * {@link findForArguments}, where the second and later types only choose between several instances.
 * One that fits the first type is used also if it isn't for the others: TypeScript, which has it in
 * the call, says what is wrong.
 */
export function findDeciding(
  ctx: AskingContext,
  tc: TypeclassRef,
  wanted: readonly WantedArgument[],
  types: readonly ts.Type[],
  at: ts.Node,
  how: ForArgumentsOptions
): ForArguments {
  const byAll = findForArguments(ctx, tc, wanted, types, at, how);
  if (byAll.kind !== "none" || !isOnlyMissing(byAll.failure)) return byAll;
  const [first, ...others] = wanted;
  const open = others.map((other): WantedArgument => ({ ...other, type: undefined }));
  const byFirst = findForArguments(ctx, tc, [first, ...open], types, at, how);
  return byFirst.kind === "none" ? byAll : byFirst;
}

/**
 * {@link findInstance}, for what a derive needs too. `steps` is the way that led to `asked`. For
 * `this` it is the instance of the class.
 */
export function lookUp(
  ctx: AskingContext,
  asked: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Found | Failure {
  const type = withoutThis(ctx.typeChecker, asked.type);
  // The same object where it can be: `lookUpPart` tells by it what a failure is about.
  const sought = type === asked.type ? asked : { ...asked, type };
  const { known } = search;
  const all = known.get(sought.type) ?? [];
  const before = all.find((f) => sameTypeclassRef(f.sought.typeclass, sought.typeclass));
  if (before) return before;
  const found = lookUpNew(ctx, sought, search, steps);
  if (isFound(found)) known.set(sought.type, [...(known.get(sought.type) ?? []), found]);
  return found;
}

function lookUpNew(
  ctx: AskingContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[]
): Found | Failure {
  const best = bestFor(ctx, sought, goalOf(sought.type), search, steps);
  return isFailure(best) ? best : withNeeds(ctx, sought, best, search, steps);
}

/**
 * The best of the instances that fit `goal`, or why there is none. `goal` is all that is asked for
 * of `sought`'s type, which can be some of its members.
 */
export function bestFor(
  ctx: AskingContext,
  sought: InstanceType,
  goal: Goal,
  { without, at, levels }: Search,
  steps: readonly Step[] = []
): Fitting | Failure {
  const { typeclass, others } = sought;
  const fitting = fittingInstances(ctx, typeclass, goal, { without, others, at });
  if (fitting.length === 0) return nothingFits(ctx, sought, steps, at);
  const { best, tie } = choose(ctx, fitting);
  if (tie) return { why: "ambiguous", candidates: tie, covers: !isExactFit(best), sought, steps };
  return (best.instance.resolved.generic && unendingFailure(ctx, sought, steps, levels)) || best;
}

/** `steps` came by `sought` before, or go on without an end. */
export function unendingFailure(
  { typeChecker: checker }: AskingContext,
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
  ctx: AskingContext,
  sought: InstanceType,
  steps: readonly Step[],
  at: ts.Node | undefined
): Failure {
  const end = unfollowedAlias(ctx, sought, at);
  if (end) return { why: "alias", end, sought, steps };
  const { typeclass, type } = sought;
  const { near, companions } = poolsOf(ctx, typeclass);
  const isHidden = ({ resolved }: PlacedInstance): boolean => !isReadable(ctx, resolved, at);
  const outOfReach = [
    ...exactOf(ctx, typeclass, goalOf(type), near.all.filter(isHidden)),
    ...(companions.get(type) ?? []),
  ]
    .map((f) => f.instance)
    .find((i) => i.resolved.forType === type && isHidden(i));
  return { why: "missing", outOfReach, sought, steps };
}

/** The instance chosen for `sought`, with one for each parameter of a generic one. */
export function withNeeds(
  ctx: AskingContext,
  sought: InstanceType,
  fitting: Fitting,
  search: Search,
  steps: readonly Step[] = []
): Found | Failure {
  const { instance, bound } = fitting;
  const needs: Part[] = [];
  for (const wanted of instance.resolved.generic?.needs ?? []) {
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
  ctx: AskingContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Part | Failure {
  const found = lookUp(ctx, sought, search, steps);
  if (isFound(found) || found.why !== "missing" || found.sought !== sought) return found;
  const apart = search.takeApart?.(sought, steps) ?? found;
  return typeof apart === "function" ? { sought, apart } : apart;
}

/** {@link findInstance}, for a derive that says in `search` what it does where nothing fits. */
export function findPart(
  ctx: AskingContext,
  sought: InstanceType,
  search: Search,
  steps: readonly Step[] = []
): Part | Failure {
  const part = lookUpPart(ctx, sought, search, steps);
  if (isFailure(part) || isTakenApart(part) || !search.at) return part;
  return tooEarly(ctx, part, search.at, steps) ?? part;
}

/** The alias that ends the walk from the type, if an instance is for a use of it. */
function unfollowedAlias(
  ctx: AskingContext,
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
 * a `@derive` or as a constant, if `at` can run before that. Something
 * derived that was asked for itself is then only missing: `summon` and
 * `implicit()` derive a copy of it, as they did.
 */
function tooEarly(
  ctx: AskingContext,
  { sought, instance, needs }: Found,
  at: ts.Node,
  steps: readonly Step[] = [],
  seen = new Set<Found>()
): Failure | undefined {
  const { origin } = instance.resolved;
  const isHandWritten = isLocalConstant(ctx, instance);
  if (
    origin &&
    (isHandWritten || isComing(ctx, instance)) &&
    !companionAssignedBefore(at, origin, ctx.typeChecker, scanWarnings(ctx))
  ) {
    return isHandWritten || steps.length > 0
      ? { why: "early", by: instance, sought, steps }
      : { why: "missing", later: instance, sought, steps };
  }
  for (const need of needs) {
    if (isTakenApart(need) || seen.has(need)) continue;
    seen.add(need);
    const way = [...steps, { sought, by: instance, needs: need.sought }];
    const early = tooEarly(ctx, need, at, way, seen);
    if (early) return early;
  }
  return undefined;
}

/**
 * The second and later types of `found`, an instance that a function makes: `string` and `number`
 * of a `MapLike<Map<string, number>, string, number>`. Undefined for one that isn't known.
 */
export function otherTypesOf(
  { typeChecker: checker }: AskingContext,
  { instance, bound, sought }: Found
): readonly (ts.Type | undefined)[] {
  const { generic } = instance.resolved;
  if (!generic || !bound) return [];
  return generic.head.rest.map((own, i) => {
    const known = knownType(checker, own, generic.params, bound);
    if (known) return known;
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
  ctx: AskingContext,
  { typeclass: tc, type }: InstanceType,
  at?: ts.Node
): PlacedInstance[] {
  const { typeChecker: checker } = ctx;
  const { near, home } = poolsOf(ctx, tc);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return [];
  const parts = typesToTry(checker, type);
  const all = [...near.all, ...home().all].filter(
    ({ resolved }) =>
      !resolved.generic &&
      !resolved.namesOnly &&
      parts.some((part) => isPartOfUnion(checker, part, resolved.forType)) &&
      isReadable(ctx, resolved, at)
  );
  return firstOfEach(all, (i) => i.identity);
}

/**
 * What would be an instance for `sought`, and lacks only the tag: in the file,
 * in a module that it imports, or in the typeclass's package. For a message.
 */
export function untaggedInstances(ctx: MacroContext, sought: InstanceType): PlacedInstance[] {
  const { typeChecker: checker, program, sourceFile } = ctx;
  const { typeclass: tc } = sought;
  const warn = scanWarnings(ctx);
  const scan = instanceScanner;
  const lacksTag = (i: ScannedInstance): boolean => !isAutomatic(i);
  const functionsOf = (module: ts.Symbol): ScannedInstance[] =>
    checker.getExportsOfModule(module).flatMap((exported) => {
      const decl = aliased(checker, exported).declarations?.find(ts.isFunctionDeclaration);
      return (decl && scan.scanFunction(checker, decl, exported.name, program, warn)) ?? [];
    });
  const own = [
    ...scan.scanLocalFile(checker, sourceFile, program, warn, tc),
    ...sourceFile.statements.flatMap((s) =>
      ts.isFunctionDeclaration(s) && s.name
        ? (scan.scanFunction(checker, s, s.name.text, program, warn) ?? [])
        : []
    ),
  ];
  const all = asScopeInstances(ctx, own.filter(lacksTag), tc, "local-scope");
  for (const entry of [...importedModules(ctx), ...homeModules(ctx, tc)]) {
    const { module, resolvedPath } = entry;
    const theirs = scan.scanModule(checker, module, resolvedPath, program, warn, tc);
    const scanned = [...theirs, ...functionsOf(module)].filter(lacksTag);
    all.push(...asScopeInstances(ctx, scanned, tc, "module-scan", entry));
  }
  const found = all.map((i) => placed(ctx, tc, i)).filter((i) => !!fittingFor(ctx, sought, i));
  return firstOfEach(found, (i) => originKey(i.resolved));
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
 * without the import, the code wouldn't compile.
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
  const { sought, needs } = found;
  const rest = needs.flatMap((need) => broughtIn(ctx, need, searchWithout, found, seen));
  const instead = insteadOf(found, goalOf(sought.type), (without) =>
    lookUpPart(ctx, sought, searchWithout(without))
  );
  return instead ? [{ found, instead, parent }, ...rest] : rest;
}

/**
 * What `lookUp` finds in place of `found`, the winner for `goal`, without what came with an import
 * made for something else. Undefined if that is no other. An instance that comes with its own type
 * (`eqColor` with `Color`) is expected: only another for that very type counts then.
 */
export function insteadOf<T extends Part | "in place">(
  { sought, instance }: Found,
  goal: Goal,
  lookUp: (without: Without) => T | Failure | undefined
): T | undefined {
  if (instance.place !== 3) return undefined;
  const isExpected = comesWithItsType(instance, goal);
  const instead = lookUp(withoutBroughtIn(instance, goal));
  if (!instead || (instead !== "in place" && isFailure(instead))) return undefined;
  const isOther =
    instead === "in place" || isTakenApart(instead)
      ? !isExpected
      : instead.instance.identity !== instance.identity &&
        (!isExpected || (isExactFit(instead) && instead.sought.type === sought.type));
  return isOther ? instead : undefined;
}

/** Leaves out what came with an import made for something else, as `instance` did for `goal`. */
function withoutBroughtIn(instance: PlacedInstance, goal: Goal): Without {
  const isExpected = comesWithItsType(instance, goal);
  const isSame = (other: Goal): boolean =>
    isExpected && (other === goal || (!!goal.type && other.type === goal.type));
  return (i, other) => i.place === 3 && (isSame(other) || !comesWithItsType(i, other));
}

/** Does the file that declares the instance declare the type it is for as well? */
function comesWithItsType({ resolved }: PlacedInstance, { members, type }: Goal): boolean {
  const { origin, forType } = resolved;
  if (!origin) return false;
  const file = origin.getSourceFile();
  // Some of a union have lost the name it was written with; the instance's own type has it.
  return [...members, type ?? forType]
    .flatMap((t) => [t.aliasSymbol, t.symbol])
    .some((s) => s && declaringFiles(s).includes(file));
}
