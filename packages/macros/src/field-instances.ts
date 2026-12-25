/**
 * The instances that a derive uses for the fields it can also handle in place:
 * primitives (brands, literals and enums too), arrays and tuples (PEP-073).
 *
 * `@derive(Eq)` compares a `name: string` with `===`, unless the file has an
 * `Eq<string>` of its own in scope. Only an instance with a tag counts here
 * (`@impl`, or made by a derive), because no derive looked for one before
 * 0.6.0. The lookup of any other type is `resolveInstance`'s, which needs no
 * tag; {@link settleTie} orders what it calls ambiguous.
 *
 * Of the instances that fit, the best match wins, then the nearest:
 * the file's own, those it imports by name, those that come with an import of
 * something else, and last those of the typeclass's own package.
 *
 * Types are compared through the checker, never by name (CLAUDE.md "Deciding
 * what a type is"). Shape (CLAUDE.md "Resolving things a macro just
 * generated"): everything is read through `instancesInScope`, which reads the
 * live same-pass table.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  isJSDocTagAtLineStart,
  packageNameOfSourceFile,
  sharedAcrossBuilds,
  typeclassModuleOf,
} from "@typesugar/core";
import {
  enumTypeOf,
  instancesInScope,
  isTypeMatch,
  isWorkingInstance,
  scanWarnings,
  type AmbiguousInstances,
  type ResolvedInstance,
  type ScopeInstance,
} from "./instance-resolver.js";
import { derivedTypeclassesOf } from "./instance-scanner.js";
import { isOneType, isSameReference } from "./one-type.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// Instances, and how near they are
// ============================================================================

/** 1: the file. 2: a name it imports. 3: another export of a module it imports. 4: the typeclass's package. */
type Place = 1 | 2 | 3 | 4;

/** An instance that a derive found in scope. */
export interface FieldInstance {
  readonly resolved: ResolvedInstance;
  readonly place: Place;
  /** It has an `@impl` tag, or a derive makes it. */
  readonly tagged: boolean;
  /** The declaration it stands for: `eqString`'s, for `const eqText: Eq<string> = eqString`. */
  readonly identity: ts.Node | string;
  /** The typeclass's own package declares it. */
  readonly isStd: boolean;
}

/** What the file calls `instance`: `eqText`, or `Money.Eq`. A default export's name is its constant's. */
export function nameOf({ resolved }: FieldInstance): string {
  const { localName, exportName, origin } = resolved;
  if (localName) return localName;
  const isNamed = origin && ts.isVariableDeclaration(origin) && ts.isIdentifier(origin.name);
  return isDefaultExport(resolved) && isNamed ? (origin.name as ts.Identifier).text : exportName;
}

export function isDefaultExport({ exportName }: ResolvedInstance): boolean {
  return exportName === "default";
}

function isTagged({ detectedVia, origin }: ScopeInstance): boolean {
  if (detectedVia !== "type-annotation") return true;
  // A bare tag leaves it to the annotation to say which instance it is.
  const statement = origin && ts.isVariableDeclaration(origin) ? origin.parent.parent : origin;
  return (
    !!statement &&
    ts.getJSDocTags(statement).some((t) => t.tagName.text === "impl" && isJSDocTagAtLineStart(t))
  );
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

/** `resolved` with what decides between it and others. */
function fieldInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  resolved: ResolvedInstance | ScopeInstance
): FieldInstance {
  const { origin, source, sourceModule, exportName } = resolved;
  const identity = origin ? standsFor(ctx, tc, origin) : `${sourceModule}\0${exportName}`;
  const home = tc.symbol ? typeclassModuleOf(tc.symbol) : tc.module;
  const isOfHome = (node: ts.Node | string | undefined): boolean =>
    !!node && typeof node === "object" && packageNameOfSourceFile(node.getSourceFile()) === home;
  const place =
    source === "local-scope" ? 1 : source === "explicit-import" ? 2 : isOfHome(origin) ? 4 : 3;
  return {
    resolved,
    place,
    tagged: "detectedVia" in resolved && isTagged(resolved),
    identity,
    isStd: isOfHome(identity),
  };
}

// ============================================================================
// Which instances fit
// ============================================================================

type PrimitiveKind = "string" | "number" | "boolean" | "bigint" | "symbol";

const KINDS: readonly (readonly [PrimitiveKind, ts.TypeFlags])[] = [
  ["string", ts.TypeFlags.StringLike],
  ["number", ts.TypeFlags.NumberLike],
  ["boolean", ts.TypeFlags.BooleanLike],
  ["bigint", ts.TypeFlags.BigIntLike],
  ["symbol", ts.TypeFlags.ESSymbolLike],
];

/** `string`, `number` and so on: not a literal, an enum or a brand. */
const WHOLE_PRIMITIVE =
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol;

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

function membersOf(t: ts.Type): readonly ts.Type[] {
  return t.isUnion() ? t.types : [t];
}

/** What `typeof` says of every value of `t`, which is no union. */
function kindOf(t: ts.Type): PrimitiveKind | undefined {
  if (t.isIntersection()) return t.types.map(kindOf).find((kind) => kind !== undefined);
  return KINDS.find(([, flags]) => t.flags & flags)?.[0];
}

/** What `typeof` says of every value of `t`, if it is the same for all. */
export function primitiveKindOf(t: ts.Type): PrimitiveKind | undefined {
  return oneKind(membersOf(t));
}

/** The one {@link kindOf} the members, if they have one. */
function oneKind(members: readonly ts.Type[]): PrimitiveKind | undefined {
  const kinds = new Set(members.map(kindOf));
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

function isListType(ctx: MacroContext, t: ts.Type): boolean {
  return ctx.typeChecker.isArrayType(t) || ctx.typeChecker.isTupleType(t);
}

/** The type arguments of an array or a tuple: its elements. */
function elementsOf(ctx: MacroContext, t: ts.Type): readonly ts.Type[] {
  return ctx.typeChecker.getTypeArguments(t as ts.TypeReference);
}

/**
 * Is `a` the type `b`, however each is written? Another name for the same
 * fields isn't: an instance for it only covers this one.
 */
function isItself(ctx: MacroContext, a: readonly ts.Type[], b: readonly ts.Type[]): boolean {
  const { typeChecker: checker } = ctx;
  const hasNoName = (t: ts.Type): boolean =>
    !t.aliasSymbol && !!t.symbol && (t.symbol.flags & ts.SymbolFlags.TypeLiteral) !== 0;
  const same = (x: ts.Type, y: ts.Type): boolean => {
    if (x === y) return true;
    if (x.isUnion() || y.isUnion()) return isItself(ctx, membersOf(x), membersOf(y));
    if (x.isIntersection() && y.isIntersection()) return isItself(ctx, x.types, y.types);
    if (isListType(ctx, x) && isListType(ctx, y)) {
      const [mine, theirs] = [elementsOf(ctx, x), elementsOf(ctx, y)];
      return isOneType(checker, x, y) && mine.every((e, i) => same(e, theirs[i]));
    }
    return hasNoName(x) && hasNoName(y) && isOneType(checker, x, y);
  };
  return a.length === b.length && a.every((x) => b.some((y) => same(x, y)));
}

/**
 * Does the typeclass only take values of its type, and never give one back?
 * Then an instance for `string` also serves a literal, a brand or an enum of
 * strings: `Eq`, `Ord`, `Hash`, `Show`, `Debug`. Read from the declaration. A
 * type that no member mentions (`TypeGuard`'s) is not taken either.
 */
export function onlyTakes({ typeChecker: checker }: MacroContext, tc: TypeclassRef): boolean {
  let takes = false;
  let gives = false;
  const read = (symbol: ts.Symbol | undefined, depth: number): void => {
    const [decl, ...others] = symbol?.declarations ?? [];
    const [param, ...more] =
      decl && ts.isInterfaceDeclaration(decl) ? (decl.typeParameters ?? []) : [];
    if (!param || more.length > 0 || others.length > 0 || depth > 10) {
      gives = true;
      return;
    }
    const own = checker.getSymbolAtLocation(param.name);
    const visit = (node: ts.Node, taken: boolean): void => {
      if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === own) {
        if (taken) takes = true;
        else gives = true;
      }
      const flips = ts.isFunctionLike(node) ? new Set<ts.Node>(node.parameters) : undefined;
      ts.forEachChild(node, (child) => visit(child, flips?.has(child) ? !taken : taken));
    };
    const { members, heritageClauses } = decl as ts.InterfaceDeclaration;
    for (const member of members) visit(member, false);
    // `Ord<A> extends Eq<A>`: the base's members as well.
    for (const base of heritageClauses?.flatMap((h) => h.types) ?? []) {
      let next = checker.getSymbolAtLocation(base.expression);
      if (next && next.flags & ts.SymbolFlags.Alias) next = checker.getAliasedSymbol(next);
      read(next, depth + 1);
    }
  };
  read(tc.symbol, 0);
  return takes && !gives;
}

/** How well an instance fits: for the type itself, for its enum, or for a wider type that covers it. */
type Fit = 3 | 2 | 1;

/** A type to find an instance for, as the members of a union: the checker can't make a type of some of them. */
type Goal = readonly ts.Type[];

function fitOf(ctx: MacroContext, tc: TypeclassRef, goal: Goal, own: ts.Type): Fit | undefined {
  const { typeChecker: checker } = ctx;
  if (isItself(ctx, goal, membersOf(own))) return 3;
  const kind = oneKind(goal);
  if (!kind) {
    // Arrays and tuples: not an `Eq<number[]>` for the `Color[]` of an enum.
    return goal.length === 1 && isOneType(checker, goal[0], own) ? 1 : undefined;
  }
  const isEnum = goal.every((t) => enumTypeOf(checker, t) === own);
  const isWhole = (own.flags & WHOLE_PRIMITIVE) !== 0 && oneKind(membersOf(own)) === kind;
  if (!isEnum && !isWhole) return undefined;
  return onlyTakes(ctx, tc) ? (isEnum ? 2 : 1) : undefined;
}

/**
 * The best match, then the nearest. With a `tie`, those are equally good and
 * equally near, and `best` is only the first.
 */
function choose(found: readonly { readonly instance: FieldInstance; readonly fit: number }[]): {
  best: FieldInstance;
  tie?: readonly FieldInstance[];
} {
  const fit = Math.max(...found.map((f) => f.fit));
  const fitting = found.filter((f) => f.fit === fit).map((f) => f.instance);
  const place = Math.min(...fitting.map((i) => i.place));
  // One declaration that comes through two imports is one instance.
  const nearest = [
    ...new Map(
      fitting.filter((i) => i.place === place).map((i) => [i.identity, i] as const)
    ).values(),
  ];
  // Whichever of std's it is, the derive does the same in place.
  const isTie = nearest.length > 1 && !nearest.every((i) => i.isStd);
  return { best: nearest[0], tie: isTie ? nearest : undefined };
}

/** The tagged instances of `tc` that fit `goal`. */
function fitting(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal
): { instance: FieldInstance; fit: Fit }[] {
  return instancesInScope(ctx, tc).flatMap((found) => {
    const fit = isTagged(found) && fitOf(ctx, tc, goal, found.forType);
    if (!fit || !isWorkingInstance(ctx, found)) return [];
    return { instance: fieldInstance(ctx, tc, found), fit };
  });
}

// ============================================================================
// What a derivation used
// ============================================================================

/** An instance that a derived field uses. */
export interface FieldUse {
  /** `address.name`, for a field of a type that `Clone` copies in place. */
  readonly field: string;
  readonly type: ts.Type;
  readonly instance: FieldInstance;
  /** The instance is for `type` itself, not for a type that covers it. */
  readonly isExact: boolean;
  /** 0.5.0 derived the type, and handled this field in place, whatever was in scope. */
  readonly isNew: boolean;
  /** What would be used without the imports made for something else, if it isn't this one (TS9053). */
  readonly instead?: InsteadOf | "in place";
}

export interface InsteadOf {
  readonly instance: FieldInstance;
  readonly isExact: boolean;
}

/**
 * The derivation in progress. Shared by the two builds of this package, like
 * the strategies that report to it (F20).
 */
const progress = sharedAcrossBuilds("fieldInstances@1", () => ({
  field: "",
  uses: [] as FieldUse[],
  /** 0.5.0 refused to derive the type ({@link noteFirstDerived}). */
  isFirst: false,
  /** Above 0, only what the derive does in place is asked for. */
  inPlaceOnly: 0,
}));

/** Runs a derivation, and gives the instances that its fields used. */
export function withFieldUses<T>(derivation: () => T): { result: T; uses: readonly FieldUse[] } {
  const { field, uses, isFirst } = progress;
  Object.assign(progress, { field: "", uses: [], isFirst: false });
  try {
    const result = derivation();
    const isNew = !progress.isFirst;
    return { result, uses: progress.uses.map((u) => ({ ...u, isNew: u.isNew && isNew })) };
  } finally {
    Object.assign(progress, { field, uses, isFirst });
  }
}

// remove-in 0.7.0: this, its calls and `isNew`, which only TS9054 reads
/** Says that 0.5.0 refused the type, for one of its fields: then no field of it has changed. */
export function noteFirstDerived(): void {
  progress.isFirst = true;
}

/** Runs `generate`, which makes the code for the field `name`. */
export function inField<T>(name: string, generate: () => T): T {
  const outer = progress.field;
  progress.field = outer ? `${outer}.${name}` : name;
  try {
    return generate();
  } finally {
    progress.field = outer;
  }
}

function record(use: Omit<FieldUse, "field">): void {
  const { field, uses } = progress;
  if (uses.some((u) => u.field === field && u.instance.identity === use.instance.identity)) return;
  uses.push({ field, ...use });
}

/**
 * Two instances fit a field equally well, and are equally near: TS9052, where
 * the derivation is reported. By its name in the other build (F20).
 */
export class AmbiguousField extends Error {
  constructor(
    readonly field: string,
    readonly type: ts.Type,
    readonly candidates: readonly FieldInstance[],
    /** They are for a type that only covers the field's. */
    readonly covers: boolean
  ) {
    super(`${candidates.map(nameOf).join(" and ")} fit equally well`);
    this.name = "AmbiguousField";
  }
}

export function isAmbiguousField(e: unknown): e is AmbiguousField {
  return e instanceof Error && e.name === "AmbiguousField" && "candidates" in e;
}

/** The instances of a field can't be told apart at run time: the derive is refused with this. */
export class UndecidableField extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "DerivationRefused";
  }
}

// ============================================================================
// Lookups for types that a derive handles in place
// ============================================================================

export interface OwnLookup {
  /** An optional field: its `undefined` isn't part of the type written for it. */
  readonly optional?: boolean;
  /** Only ask: nothing is recorded. */
  readonly probe?: boolean;
  /** Whether the derive could do without an instance; asked only for a warning. */
  readonly inPlace?: () => boolean;
}

/** An instance to use for a value that a derive would otherwise handle in place. */
export interface OwnInstance {
  readonly resolved: ResolvedInstance;
  /** What to handle before it is called: values that the instance isn't for. */
  readonly besides: "nothing" | "undefined" | "null and undefined";
}

/** Is `t` primitives only, or arrays and tuples only, `null` and `undefined` aside? */
export function isHandledInPlace(ctx: MacroContext, t: ts.Type): boolean {
  const members = presentMembers(t);
  return (
    members.length > 0 &&
    (members.every((m) => kindOf(m) !== undefined) || members.every((m) => isListType(ctx, m)))
  );
}

function presentMembers(t: ts.Type): readonly ts.Type[] {
  return membersOf(t).filter((m) => !(m.flags & NULLISH));
}

interface Found {
  readonly instance: FieldInstance;
  readonly fit: Fit;
  /** All that fit, the winner included. */
  readonly all: readonly { readonly instance: FieldInstance; readonly fit: Fit }[];
}

/**
 * The winner for `goal`, or undefined if none fits or it is one of std's: what
 * a derive does in place is the same as that. {@link AmbiguousField} for a tie.
 */
function ownFor(ctx: MacroContext, tc: TypeclassRef, goal: Goal, t: ts.Type): Found | undefined {
  const all = fitting(ctx, tc, goal);
  if (all.length === 0) return undefined;
  const { best, tie } = choose(all);
  if (tie) throw new AmbiguousField(progress.field, t, tie, !all.some((f) => f.fit === 3));
  if (best.isStd) return undefined;
  return { instance: best, fit: all.find((f) => f.instance === best)!.fit, all };
}

/** {@link ownFor} values that are all of one kind, which `typeof` can't tell apart further. */
function ownForKind(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  t: ts.Type
): Found | undefined {
  const own = ownFor(ctx, tc, goal, t);
  if (own?.fit === 3) return own;
  const { typeChecker: checker } = ctx;
  const parts = new Map<ts.Type | undefined, ts.Type[]>();
  for (const member of goal) {
    const part = member.isIntersection() ? member : enumTypeOf(checker, member);
    parts.set(part, [...(parts.get(part) ?? []), member]);
  }
  if (parts.size < 2) return own;
  const owns = [...parts].map(([part, members]) => ({
    text: (part ? [part] : members).map((m) => checker.typeToString(m)).join(" | "),
    instance: ownFor(ctx, tc, members, t)?.instance,
  }));
  const odd = owns.find((o) => o.instance?.identity !== owns[0].instance?.identity);
  if (!odd) return own;
  const says = ({ text, instance }: (typeof owns)[number]): string =>
    instance ? `${nameOf(instance)} is for ${text}` : `no instance of your own is for ${text}`;
  const whole = owns.map((o) => o.text).join(" | ");
  throw new UndecidableField(
    `\`${progress.field}\` can be ${owns.map((o) => o.text).join(" or ")}, and nothing tells ` +
      `these values apart at run time: ${says(owns[0])}, and ${says(odd)}. Declare an instance ` +
      `for the whole type, /** @impl */ const …: ${tc.name}<${whole}>`
  );
}

/**
 * The instance to use for a value of type `t`, as a whole, in place of what
 * the derive does itself. Undefined when there is none, when std's own is the
 * one that fits, and for a type that no derive handles in place.
 *
 * `null` and `undefined` are part of the type first (`Eq<string | null>`), and
 * then taken apart.
 */
export function ownInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  { optional = false, probe = false, inPlace = () => true }: OwnLookup = {}
): OwnInstance | undefined {
  if (progress.inPlaceOnly > 0 || !isHandledInPlace(ctx, t)) return undefined;
  const all = membersOf(t);
  const written = optional ? all.filter((m) => !(m.flags & ts.TypeFlags.Undefined)) : all;
  const present = presentMembers(t);
  const whole = written.length > present.length ? ownFor(ctx, tc, written, t) : undefined;
  const found = whole ?? (oneKind(present) ? ownForKind : ownFor)(ctx, tc, present, t);
  if (!found) return undefined;
  const { instance } = found;
  if (!probe) {
    if (!inPlace()) noteFirstDerived();
    const [isNew, isExact] = [true, found.fit === 3];
    record({ type: t, instance, isExact, isNew, instead: instead(found, present, inPlace) });
  }
  // With `exactOptionalPropertyTypes`, only `optional` says that the field can be absent.
  const isForAll = !optional && (whole ? written : present).length === all.length;
  return {
    resolved: instance.resolved,
    besides: isForAll ? "nothing" : whole ? "undefined" : "null and undefined",
  };
}

/** One kind of value in a union of primitives, with the instance for it. */
export interface KindCase {
  /** What `typeof` gives for it. */
  readonly kind: PrimitiveKind;
  readonly resolved: ResolvedInstance;
}

/**
 * For a union of several kinds of primitive (`string | number`) that has no
 * instance as a whole: the kinds that have one. Empty for any other type.
 */
export function ownKinds(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  { probe = false }: OwnLookup = {}
): readonly KindCase[] {
  const present = presentMembers(t);
  if (progress.inPlaceOnly > 0 || oneKind(present) || !isHandledInPlace(ctx, t)) return [];
  if (present.some((m) => isListType(ctx, m))) return [];
  return KINDS.flatMap(([kind]) => {
    const goal = present.filter((m) => kindOf(m) === kind);
    const found = goal.length > 0 ? ownForKind(ctx, tc, goal, t) : undefined;
    if (!found) return [];
    const { instance } = found;
    if (!probe) {
      const [isNew, isExact] = [true, found.fit === 3];
      record({ type: t, instance, isExact, isNew, instead: instead(found, goal, () => true) });
    }
    return { kind, resolved: instance.resolved };
  });
}

/** Does any value in `t`, elements included, have an instance of its own to use? */
export function usesOwn(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  options: OwnLookup = {},
  depth = 0
): boolean {
  if (!isHandledInPlace(ctx, t) || depth > 50) return false;
  const ask = { ...options, probe: true };
  if (ownInstance(ctx, tc, t, ask) || ownKinds(ctx, tc, t, ask).length > 0) return true;
  return presentMembers(t).some(
    (m) => isListType(ctx, m) && elementsOf(ctx, m).some((e) => usesOwn(ctx, tc, e, {}, depth + 1))
  );
}

/**
 * Is there anything in scope that {@link ownInstance} could use for some type?
 * If not, what a derive makes of these types depends on the types alone.
 */
export function hasOwnInstances(ctx: MacroContext, tc: TypeclassRef): boolean {
  return instancesInScope(ctx, tc).some(
    (i) => isTagged(i) && isHandledInPlace(ctx, i.forType) && !fieldInstance(ctx, tc, i).isStd
  );
}

/** Runs `ask` as if there were no instances that {@link ownInstance} could use. */
export function inPlaceOnly<T>(ask: () => T): T {
  progress.inPlaceOnly++;
  try {
    return ask();
  } finally {
    progress.inPlaceOnly--;
  }
}

/**
 * What would be used in place of `found` without the imports made for something
 * else that bring it, if that is another (TS9053). An instance that comes with
 * its own type (`eqColor` with `Color`) is expected: only another for that
 * very type counts then.
 */
function instead(
  { instance, all }: Pick<Found, "instance" | "all">,
  goal: Goal,
  inPlace: () => boolean
): FieldUse["instead"] {
  if (instance.place !== 3) return undefined;
  const isExpected = (i: FieldInstance): boolean => comesWithItsType(i, goal);
  const expected = isExpected(instance);
  const rest = all.filter(({ instance: i }) => i.place !== 3 || (!expected && isExpected(i)));
  if (rest.length === 0) return !expected && inPlace() ? "in place" : undefined;
  const { best, tie } = choose(rest);
  if (tie || best.identity === instance.identity) return undefined;
  const isExact = rest.some((f) => f.instance === best && f.fit === 3);
  return expected && !isExact ? undefined : { instance: best, isExact };
}

/** Does the file that declares the instance declare the type it is for as well? */
function comesWithItsType({ resolved }: FieldInstance, goal: Goal): boolean {
  const { origin, declaredFor } = resolved;
  if (!origin) return false;
  const file = origin.getSourceFile();
  // A union with `undefined` has lost the name it was written with; the instance's own type has it.
  return [...goal, ...(goal.length > 1 && declaredFor ? [declaredFor] : [])]
    .flatMap((t) => [t.aliasSymbol, t.symbol])
    .some((s) => s?.declarations?.some((d) => d.getSourceFile() === file));
}

// ============================================================================
// Lookups of other types, which 0.5.0 made too
// ============================================================================

/** Is an instance for `own` one for `t` itself, not only for a type with the same fields? */
function isFor(ctx: MacroContext, t: ts.Type, own: ts.Type): boolean {
  return isItself(ctx, [t], [own]) || isSameReference(ctx.typeChecker, t, own);
}

/** The {@link FieldInstance} for what `resolveInstance` found. */
function asFieldInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  resolved: ResolvedInstance
): FieldInstance {
  const found = instancesInScope(ctx, tc).find(
    (i) => i.origin === resolved.origin && i.exportName === resolved.exportName
  );
  return fieldInstance(ctx, tc, found ? { ...found, ...resolved } : resolved);
}

/**
 * The one to use of several that `resolveInstance` calls ambiguous for a value
 * of type `t`. The typeclass's own package comes last, and one with a tag
 * before one without. With a `fallback` the derive can do without any, as it
 * did, so only one with a tag counts. {@link AmbiguousField} for a tie.
 */
export function settleTie(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  candidates: AmbiguousInstances["candidates"],
  fallback: boolean
): ResolvedInstance | undefined {
  const all = candidates.map((c) => ({
    instance: asFieldInstance(ctx, tc, c),
    fit: isFor(ctx, t, c.declaredFor ?? c.forType) ? 3 : 1,
  }));
  const near = all.filter((f) => f.instance.place !== 4);
  const tagged = near.filter((f) => f.instance.tagged);
  if (fallback && tagged.length === 0) return undefined;
  const { best, tie } = choose(tagged.length > 0 ? tagged : near.length > 0 ? near : all);
  if (tie) {
    const covers = !candidates.some((c) => c.sameTypeIdentity);
    throw new AmbiguousField(progress.field, t, tie, covers);
  }
  return best.resolved;
}

/** Records that a field uses `resolved` for a value of type `t`, which 0.5.0 looked up too. */
export function recordFound(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  resolved: ResolvedInstance,
  inPlace: boolean
): void {
  const instance = asFieldInstance(ctx, tc, resolved);
  const fitOfType = (own: ts.Type): Fit => (isFor(ctx, t, own) ? 3 : 1);
  const isExact = fitOfType(resolved.declaredFor ?? resolved.forType) === 3;
  let other: FieldUse["instead"];
  if (instance.place === 3) {
    const all = instancesInScope(ctx, tc)
      .filter((i) => isTypeMatch(ctx.typeChecker, t, i.forType, scanWarnings(ctx)))
      .filter((i) => isWorkingInstance(ctx, i))
      .map((i) => ({ instance: fieldInstance(ctx, tc, i), fit: fitOfType(i.forType) }));
    other = instead({ instance, all }, [t], () => inPlace);
  }
  record({ type: t, instance, isExact, isNew: false, instead: other });
}
