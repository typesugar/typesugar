/**
 * The instances that a derive uses for the fields it can also handle in place:
 * primitives (brands, literals and enums too), arrays and tuples (PEP-073).
 *
 * `@derive(Eq)` compares a `name: string` with `===`, unless the file has an
 * `Eq<string>` of its own in scope. Which one is `instance-lookup.ts`'s rule.
 * The lookup of any other type is `resolveInstance`'s; {@link settleTie} orders
 * what it calls ambiguous.
 *
 * Types are compared through the checker, never by name (CLAUDE.md "Deciding
 * what a type is"). Shape (CLAUDE.md "Resolving things a macro just
 * generated"): everything is read through `instancesInScope`, which reads the
 * live same-pass table.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { sharedAcrossBuilds } from "@typesugar/core";
import {
  enumTypeOf,
  instancesInScope,
  type AmbiguousInstances,
  type ResolvedInstance,
} from "./instance-resolver.js";
import {
  choose,
  comesWithItsType,
  fittingInstances,
  nameOf,
  placed,
  type Fitting,
  type PlacedInstance,
  type Where,
  type Without,
} from "./instance-lookup.js";
import { isSameReference } from "./one-type.js";
import {
  goalOf,
  isSameType,
  KINDS,
  kindOf,
  membersOf,
  oneKind,
  type Fit,
  type Goal,
  type PrimitiveKind,
} from "./type-matching.js";
import type { TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// Which instances fit
// ============================================================================

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

function isListType(ctx: MacroContext, t: ts.Type): boolean {
  return ctx.typeChecker.isArrayType(t) || ctx.typeChecker.isTupleType(t);
}

/** The type arguments of an array or a tuple: its elements. */
function elementsOf(ctx: MacroContext, t: ts.Type): readonly ts.Type[] {
  return ctx.typeChecker.getTypeArguments(t as ts.TypeReference);
}

/** Some of a union's members as what to find an instance for, or the one type that is left. */
function goalOfSome(members: readonly ts.Type[]): Goal {
  return { members, type: members.length === 1 ? members[0] : undefined };
}

/** {@link choose}, but not between std's own: whichever it is, the derive does the same in place. */
function chooseField(
  ctx: MacroContext,
  fitting: readonly Fitting[]
): { best: Fitting; tie?: readonly PlacedInstance[] } {
  const { best, tie } = choose(ctx, fitting);
  return { best, tie: tie?.every((i) => i.isStd) ? undefined : tie };
}

/** The instances of `tc` that fit `goal`. No derive uses a generic one yet. */
function fitting(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  { nearOnly, without = () => false }: Where = {}
): readonly Fitting[] {
  const isLeftOut: Without = (i, g) => !!i.resolved.generic || without(i, g);
  return fittingInstances(ctx, tc, goal, { nearOnly, without: isLeftOut });
}

// ============================================================================
// What a derivation used
// ============================================================================

/** An instance that a derived field uses. */
export interface FieldUse {
  /** `address.name`, for a field of a type that `Clone` copies in place. */
  readonly field: string;
  readonly type: ts.Type;
  readonly instance: PlacedInstance;
  /** The instance is for `type` itself, not for a type that covers it. */
  readonly isExact: boolean;
  /** 0.5.0 derived the type, and handled this field in place, whatever was in scope. */
  readonly isNew: boolean;
  /** What would be used without the imports made for something else, if it isn't this one (TS9053). */
  readonly instead?: InsteadOf | "in place";
}

export interface InsteadOf {
  readonly instance: PlacedInstance;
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
    readonly candidates: readonly PlacedInstance[],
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

/**
 * The winner for `goal`, or undefined if none fits or it is one of std's: what
 * a derive does in place is the same as that. {@link AmbiguousField} for a tie.
 */
function ownFor(ctx: MacroContext, tc: TypeclassRef, goal: Goal, t: ts.Type): Fitting | undefined {
  // Without anything nearer, std's is all that is left: no need to read its package.
  if (fitting(ctx, tc, goal, { nearOnly: true }).length === 0) return undefined;
  const all = fitting(ctx, tc, goal);
  const { best, tie } = chooseField(ctx, all);
  if (tie) throw new AmbiguousField(progress.field, t, tie, best.fit < 3);
  return best.instance.isStd ? undefined : best;
}

/** {@link ownFor} values that are all of one kind, which `typeof` can't tell apart further. */
function ownForKind(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  t: ts.Type
): Fitting | undefined {
  const own = ownFor(ctx, tc, goal, t);
  if (own?.fit === 3) return own;
  const { typeChecker: checker } = ctx;
  const parts = new Map<ts.Type | undefined, ts.Type[]>();
  for (const member of goal.members) {
    const part = member.isIntersection() ? member : enumTypeOf(checker, member);
    parts.set(part, [...(parts.get(part) ?? []), member]);
  }
  if (parts.size < 2) return own;
  const owns = [...parts].map(([part, members]) => ({
    text: (part ? [part] : members).map((m) => checker.typeToString(m)).join(" | "),
    instance: ownFor(ctx, tc, goalOfSome(members), t)?.instance,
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
  const [asWritten, rest] = [written, present].map((some) =>
    some.length === all.length ? goalOf(t) : goalOfSome(some)
  );
  const whole = written.length > present.length ? ownFor(ctx, tc, asWritten, t) : undefined;
  const found = whole ?? (oneKind(present) ? ownForKind : ownFor)(ctx, tc, rest, t);
  if (!found) return undefined;
  const { instance } = found;
  if (!probe) {
    if (!inPlace()) noteFirstDerived();
    const [isNew, isExact] = [true, found.fit === 3];
    record({ type: t, instance, isExact, isNew, instead: instead(ctx, tc, found, rest, inPlace) });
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
    const goal = goalOfSome(present.filter((m) => kindOf(m) === kind));
    const found = goal.members.length > 0 ? ownForKind(ctx, tc, goal, t) : undefined;
    if (!found) return [];
    const { instance } = found;
    if (!probe) {
      const [isNew, isExact] = [true, found.fit === 3];
      record({
        type: t,
        instance,
        isExact,
        isNew,
        instead: instead(ctx, tc, found, goal, () => true),
      });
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
    (i) => !i.generic && isHandledInPlace(ctx, i.forType) && !placed(ctx, tc, i).isStd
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
  ctx: MacroContext,
  tc: TypeclassRef,
  { instance }: Fitting,
  goal: Goal,
  inPlace: () => boolean
): FieldUse["instead"] {
  if (instance.place !== 3) return undefined;
  const expected = comesWithItsType(instance, goal);
  const isBroughtIn = (i: PlacedInstance): boolean =>
    i.place === 3 && (expected || !comesWithItsType(i, goal));
  const rest = fitting(ctx, tc, goal, { without: isBroughtIn });
  if (rest.length === 0) return !expected && inPlace() ? "in place" : undefined;
  const { best, tie } = chooseField(ctx, rest);
  if (tie || best.instance.identity === instance.identity) return undefined;
  const isExact = best.fit === 3;
  return expected && !isExact ? undefined : { instance: best.instance, isExact };
}

// ============================================================================
// Lookups of other types, which 0.5.0 made too
// ============================================================================

/** Is an instance for `own` one for `t` itself, not only for a type with the same fields? */
function isFor(ctx: MacroContext, t: ts.Type, own: ts.Type): boolean {
  return isSameType(ctx.typeChecker, t, own) || isSameReference(ctx.typeChecker, t, own);
}

/** The {@link PlacedInstance} for what `resolveInstance` found. */
function asPlaced(ctx: MacroContext, tc: TypeclassRef, resolved: ResolvedInstance): PlacedInstance {
  const found = instancesInScope(ctx, tc).find(
    (i) => i.origin === resolved.origin && i.exportName === resolved.exportName
  );
  return placed(ctx, tc, { detectedVia: "impl-tag", ...found, ...resolved });
}

/**
 * The one to use of several that `resolveInstance` calls ambiguous for a value
 * of type `t`. The typeclass's own package comes last. With a `fallback` the
 * derive can do without any, as it did, so that package's don't count.
 * {@link AmbiguousField} for a tie.
 */
export function settleTie(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  candidates: AmbiguousInstances["candidates"],
  fallback: boolean
): ResolvedInstance | undefined {
  const all = candidates.map(
    (c): Fitting => ({
      instance: asPlaced(ctx, tc, c),
      fit: isFor(ctx, t, c.declaredFor ?? c.forType) ? 3 : 1,
    })
  );
  const near = all.filter((f) => f.instance.place !== 4);
  if (fallback && near.length === 0) return undefined;
  const { best, tie } = chooseField(ctx, near.length > 0 ? near : all);
  if (tie) {
    const covers = !candidates.some((c) => c.sameTypeIdentity);
    throw new AmbiguousField(progress.field, t, tie, covers);
  }
  return best.instance.resolved;
}

/** Records that a field uses `resolved` for a value of type `t`, which 0.5.0 looked up too. */
export function recordFound(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  resolved: ResolvedInstance,
  inPlace: boolean
): void {
  const instance = asPlaced(ctx, tc, resolved);
  const fit: Fit = isFor(ctx, t, resolved.declaredFor ?? resolved.forType) ? 3 : 1;
  const other = instead(ctx, tc, { instance, fit }, goalOf(t), () => inPlace);
  record({ type: t, instance, isExact: fit === 3, isNew: false, instead: other });
}
