/**
 * The instances that a derive uses for its fields (PEP-073).
 *
 * Each field uses what `summon` would find for its type: `instance-lookup.ts`'s
 * rule. For a type that the derive handles in place, primitives (brands, literals
 * and enums too), arrays and tuples, std's own changes nothing: `@derive(Eq)`
 * compares a `name: string` with `===`, unless the file has an `Eq<string>` of
 * its own in scope ({@link ownInstance}). {@link fieldInstance} is for any other
 * type, in the derives that use generic instances ({@link TakesApart}). For the
 * rest, that lookup is still `resolveInstance`'s, and {@link settleTie} orders what
 * it calls ambiguous.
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
import type { InstanceType } from "./generic-instance.js";
import {
  broughtIn,
  choose,
  bestFor,
  eitherOf,
  fittingInstances,
  insteadOf,
  isFailure,
  isFound,
  nameOf,
  newSearch,
  nothingFits,
  placed,
  unendingFailure,
  withNeeds,
  type BroughtIn,
  type Failure,
  type Fitting,
  type Found,
  type PlacedInstance,
  type Search,
  type Step,
  type TakenApart,
  type Without,
} from "./instance-lookup.js";
import { isSameReference } from "./one-type.js";
import { previousAnswer } from "./previous-answers.js";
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
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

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

/** `goal` without its `null` and `undefined`, if it has any. */
function withoutNull({ members }: Goal): Goal | undefined {
  const present = members.filter((m) => !(m.flags & NULLISH));
  return present.length < members.length ? goalOfSome(present) : undefined;
}

/** What a field of the type `t` needs an instance for. The `undefined` of a `?` isn't part of that. */
function goalOfField(t: ts.Type, optional: boolean): Goal {
  const all = membersOf(t);
  const written = optional ? all.filter((m) => !(m.flags & ts.TypeFlags.Undefined)) : all;
  return written.length === all.length ? goalOf(t) : goalOfSome(written);
}

/** The type of a field that an instance is missing for, as a message writes it. */
export function fieldTypeText(ctx: MacroContext, t: ts.Type, optional: boolean): string {
  return goalText(ctx, goalOfField(t, optional), t);
}

// ============================================================================
// What a derivation used
// ============================================================================

/** An instance that a derived field uses. */
export interface FieldUse {
  /** `address.name`, for a field of a type that `Clone` copies in place. */
  readonly field: string;
  readonly type: ts.Type;
  /** What `found` is the winner for: a part of `type`, or all of it. */
  readonly goal: Goal;
  readonly found: Found;
  /** 0.5.0 derived the type, and handled this field in place, whatever was in scope. */
  readonly isNew: boolean;
  /** What would be used without the imports made for something else, if it isn't this one (TS9053). */
  readonly instead?: Found | "in place";
  /** The instances that `found` needs, and that came the same way. */
  readonly parts: readonly BroughtIn[];
}

// remove-in 0.7.0: this and `changes`, with TS9054
/** A field that 0.5.0 handled by another instance than it is now. */
export interface FieldChange {
  readonly field: string;
  readonly type: ts.Type;
  /** What an instance was looked for. */
  readonly goal: Goal;
  readonly previous: PlacedInstance;
  readonly now?: Found;
  /** For one that isn't found by the lookup of instances: `Money.Eq`. */
  readonly nowText?: string;
}

/** The typeclass of a derive that uses generic instances, and what it does for their requirements. */
export interface TakesApart {
  readonly typeclass: TypeclassRef;
  /**
   * How it writes an instance for a type that nothing fits, or what that lacks.
   * Undefined if it doesn't take such a type apart.
   */
  readonly write: (ctx: MacroContext, type: ts.Type) => TakenApart["apart"] | Failure | undefined;
}

/**
 * The derivation in progress. Shared by the two builds of this package, like
 * the strategies that report to it (F20).
 */
const progress = sharedAcrossBuilds("fieldInstances@3", () => ({
  field: "",
  uses: [] as FieldUse[],
  changes: [] as FieldChange[],
  /** 0.5.0 refused to derive the type ({@link noteFirstDerived}). */
  isFirst: false,
  /** Above 0, only what the derive does in place is asked for. */
  inPlaceOnly: 0,
  /** What no lookup is to find, while TS9053 asks what would be used without it. */
  without: undefined as Without | undefined,
  /** What the code is written in or next to: only the names that this can read are used. */
  at: undefined as ts.Node | undefined,
  /** Undefined for a derive that uses no generic instances yet. */
  apart: undefined as TakesApart | undefined,
  /** The way from the field's type to the part of it that is asked for. */
  steps: [] as readonly Step[],
  /** How many steps there were before those ({@link inMethod}). */
  levels: 0,
  /** Why the last lookup of {@link fieldInstance} found nothing. */
  missed: undefined as Failure | undefined,
}));

/** Runs a derivation, and gives the instances that its fields used. */
export function withFieldUses<T>(
  derivation: () => T,
  { apart, at }: { readonly apart?: TakesApart; readonly at?: ts.Node } = {}
): { result: T; uses: readonly FieldUse[]; changes: readonly FieldChange[] } {
  const outer = { ...progress };
  const fresh = {
    field: "",
    uses: [],
    changes: [],
    isFirst: false,
    steps: [],
    levels: 0,
    missed: undefined,
    without: undefined,
  };
  Object.assign(progress, fresh, { apart, at });
  try {
    const result = derivation();
    const isNew = !progress.isFirst;
    const uses = progress.uses.map((u) => ({ ...u, isNew: u.isNew && isNew }));
    return { result, uses, changes: progress.changes };
  } finally {
    Object.assign(progress, outer);
  }
}

/** The derive in progress, if it uses generic instances of `tc`. */
export function takesApart(tc: TypeclassRef): TakesApart | undefined {
  const { apart } = progress;
  return apart && sameTypeclassRef(apart.typeclass, tc) ? apart : undefined;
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

function withSteps<T>(steps: readonly Step[], run: () => T): T {
  const outer = progress.steps;
  progress.steps = steps;
  try {
    return run();
  } finally {
    progress.steps = outer;
  }
}

/**
 * Runs `write`, which makes the code for `part` of `whole`, a type that the
 * derive of `tc` handles in place: an element of an array.
 */
export function inPart<T>(
  ctx: MacroContext,
  tc: TypeclassRef,
  whole: ts.Type,
  part: ts.Type,
  write: () => T
): T {
  const sought: InstanceType = { typeclass: tc, type: whole };
  const { steps, levels } = progress;
  const unending = unendingFailure(ctx, sought, steps, levels);
  if (unending) throw new FieldFailure(progress.field, unending);
  return withSteps([...steps, { sought, needs: { typeclass: tc, type: part } }], write);
}

/**
 * Runs `write`, which makes code that only runs when a method is called. So it
 * can use an instance that is being made, and a type can come up in it again.
 */
export function inMethod<T>(write: () => T): T {
  const { steps, levels } = progress;
  progress.steps = [];
  progress.levels = levels + steps.length;
  try {
    return write();
  } catch (e) {
    if (isFieldFailure(e)) {
      throw new FieldFailure(e.field, { ...e.failure, steps: [...steps, ...e.failure.steps] });
    }
    throw e;
  } finally {
    Object.assign(progress, { steps, levels });
  }
}

/**
 * Two instances fit a field equally well, or the one for it lacks another that it needs or can't
 * be used: the derive has no way around it. By its name in the other build (F20).
 */
export class FieldFailure extends Error {
  constructor(
    readonly field: string,
    readonly failure: Failure
  ) {
    super(`no instance for the field \`${field}\``);
    this.name = "FieldFailure";
  }
}

export function isFieldFailure(e: unknown): e is FieldFailure {
  return e instanceof Error && e.name === "FieldFailure" && "failure" in e;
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
  /** Whether the derive could do without an instance for all of the type; asked only for a warning. */
  readonly inPlace?: () => boolean;
}

/** An instance to use for a value that a derive would otherwise handle in place. */
export interface OwnInstance {
  readonly found: Found;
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
 * How the derive in progress looks for instances of `tc`: which it uses, and what it does with a
 * requirement that nothing fits.
 */
function searchOf(ctx: MacroContext, tc: TypeclassRef, without = progress.without): Search {
  const apart = takesApart(tc);
  const { at, levels } = progress;
  if (!apart) {
    return newSearch({ without: eitherOf(without, (i) => !!i.resolved.generic), at, levels });
  }
  return newSearch({
    without,
    at,
    levels,
    takeApart: ({ typeclass, type }, steps) => {
      if (!sameTypeclassRef(typeclass, tc)) return undefined;
      const write = lookingWithout(without, () => withSteps(steps, () => apart.write(ctx, type)));
      if (typeof write !== "function") return write;
      return (isTyped) => withSteps(steps, () => write(isTyped));
    },
  });
}

/** `goal`, which is what is sought of the type `t`, as a message writes it. */
function goalText({ typeChecker: checker }: MacroContext, goal: Goal, t: ts.Type): string {
  if (!goal.members.some((m) => m.flags & NULLISH)) {
    return checker.typeToString(checker.getNonNullableType(t));
  }
  const text = checker.typeToString(t);
  // That of an optional field, which isn't part of the goal.
  return goal.members.length < membersOf(t).length ? text.replace(/ \| undefined$/, "") : text;
}

/**
 * The winner for `goal`, with what it needs. Undefined if none fits, or, with
 * `skipsStd`, if it is one of std's. {@link FieldFailure} for a tie, and for
 * one that can't be used.
 */
function winnerFor(
  ctx: MacroContext,
  tc: TypeclassRef,
  goal: Goal,
  t: ts.Type,
  skipsStd: boolean
): Found | undefined {
  const search = searchOf(ctx, tc);
  // Without anything nearer, std's is all that is left: no need to read its package.
  if (skipsStd && fittingInstances(ctx, tc, goal, { ...search, nearOnly: true }).length === 0) {
    return undefined;
  }
  const { type } = goal;
  const sought: InstanceType = type
    ? { typeclass: tc, type }
    : { typeclass: tc, type: t, text: goalText(ctx, goal, t) };
  const { field, steps } = progress;
  const best = bestFor(ctx, sought, goal, search, steps);
  if (isFailure(best) && (best.why === "missing" || best.why === "alias")) return undefined;
  if (skipsStd && isStdOnly(best)) return undefined;
  const found = isFailure(best) ? best : withNeeds(ctx, sought, best, search, steps);
  if (isFound(found)) return found;
  throw new FieldFailure(field, found);
}

/** Is it one of std's own, or a tie between those? Whichever it is, the derive does the same in place. */
function isStdOnly(best: Fitting | Failure): boolean {
  if (!isFailure(best)) return best.instance.isStd;
  return best.why === "ambiguous" && best.candidates.every((i) => i.isStd);
}

/** {@link winnerFor} a type that the derive handles in place, as std's own instances do. */
function ownFor(ctx: MacroContext, tc: TypeclassRef, goal: Goal, t: ts.Type): Found | undefined {
  return winnerFor(ctx, tc, goal, t, true);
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
  const written = goalOfField(t, optional);
  const present = withoutNull(written) ?? written;
  const whole = present === written ? undefined : ownFor(ctx, tc, written, t);
  const found = whole ?? (oneKind(present.members) ? ownForKind : ownFor)(ctx, tc, present, t);
  if (!found) return undefined;
  const goal = whole ? written : present;
  if (!probe) {
    if (!inPlace()) noteFirstDerived();
    recordUse(ctx, tc, t, found, goal, { isNew: true, inPlace, skipsStd: true });
  }
  // With `exactOptionalPropertyTypes`, only `optional` says that the field can be absent.
  const isForAll = !optional && goal.members.length === membersOf(t).length;
  return {
    found,
    besides: isForAll ? "nothing" : whole ? "undefined" : "null and undefined",
  };
}

/** One kind of value in a union of primitives, with the instance for it. */
export interface KindCase {
  /** What `typeof` gives for it. */
  readonly kind: PrimitiveKind;
  readonly found: Found;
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
    const how = { isNew: true, inPlace: () => true, skipsStd: true };
    if (!probe) recordUse(ctx, tc, t, found, goal, how);
    return { kind, found };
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

/** Runs `ask` as if there were no instances that {@link ownInstance} could use. */
export function inPlaceOnly<T>(ask: () => T): T {
  progress.inPlaceOnly++;
  try {
    return ask();
  } finally {
    progress.inPlaceOnly--;
  }
}

/** Runs `ask` as if nothing that `without` leaves out were in scope. Undefined if it can't be derived so. */
function lookingWithout<T>(without: Without | undefined, ask: () => T): T | undefined {
  if (without === progress.without) return ask();
  const outer = progress.without;
  progress.without = without;
  try {
    return ask();
  } catch (e) {
    if (isFieldFailure(e) || e instanceof UndecidableField) return undefined;
    throw e;
  } finally {
    progress.without = outer;
  }
}

/** Records that a value of type `t` uses `found`, the winner for `goal`. */
function recordUse(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  found: Found,
  goal: Goal,
  { isNew, inPlace, skipsStd }: { isNew: boolean; inPlace: () => boolean; skipsStd: boolean }
): void {
  const { field, uses } = progress;
  const { identity } = found.instance;
  if (uses.some((u) => u.field === field && u.found.instance.identity === identity)) return;
  const search = (without: Without): Search => searchOf(ctx, tc, without);
  const present = withoutNull(goal);
  // Without one for `A | null`, the derive uses the one for `A`.
  const without = (): Found | "in place" | undefined =>
    (present && winnerFor(ctx, tc, present, t, skipsStd)) ?? (inPlace() ? "in place" : undefined);
  const instead = insteadOf(found, goal, (leftOut) => {
    const best = bestFor(ctx, found.sought, goal, search(leftOut));
    if (!isFailure(best)) return withNeeds(ctx, found.sought, best, search(leftOut));
    return best.why === "ambiguous" ? undefined : lookingWithout(leftOut, without);
  });
  const parts = found.needs.flatMap((need) => broughtIn(ctx, need, search, found));
  uses.push({ field, type: t, goal, found, isNew, instead, parts });
}

// ============================================================================
// Lookups of other types
// ============================================================================

export interface FieldLookup extends OwnLookup, OldField {
  /** The derive makes the same as std's instances do, so those aren't used. */
  readonly skipsStd?: boolean;
}

// remove-in 0.7.0: this, with TS9054
/** What 0.5.0 did with such a field. */
export interface OldField {
  /** It handled it in place, whatever was in scope ({@link FieldUse.isNew}). */
  readonly isNew?: boolean;
  /** A copy: it made it with an instance for a similar type too, or in place if there was none. */
  readonly isCopy?: boolean;
}

/**
 * The instance that `summon` would find for a value of type `t`, for a derive
 * that {@link takesApart}. If none fits, undefined, and {@link lastMissed} says
 * why. {@link FieldFailure} for a tie, and for one that lacks another that it
 * needs: the winner is final.
 */
export function fieldInstance(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  lookup: FieldLookup = {}
): Found | undefined {
  const { optional = false, probe = false, inPlace = () => false, skipsStd = false } = lookup;
  const goal = goalOfField(t, optional);
  const found = winnerFor(ctx, tc, goal, t, skipsStd);
  // remove-in 0.7.0: this call, with TS9054
  const isNew = !probe && noteOldField(ctx, tc, t, goal, found, lookup);
  if (!found) {
    progress.missed = nothingFits(ctx, { typeclass: tc, type: t }, progress.steps, progress.at);
    return undefined;
  }
  if (!probe) recordUse(ctx, tc, t, found, goal, { isNew, inPlace, skipsStd });
  return found;
}

// remove-in 0.7.0: this and its call, with TS9054
/**
 * Notes what 0.5.0 used for the field, if that is another instance than `found`. Gives whether it
 * handled the field in place.
 */
function noteOldField(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  goal: Goal,
  found: Found | undefined,
  { optional = false, skipsStd = false, isNew = false, isCopy = false }: FieldLookup
): boolean {
  const base = ctx.typeChecker.getNonNullableType(t);
  const isNull = goal.members.some((m) => m.flags & ts.TypeFlags.Null);
  // 0.5.0 looked for an optional field's type with the `undefined`, but not to copy it. Then,
  // or if nothing here was for the type with its `null`, it looked for the type without them.
  const first = !optional ? [goal.type ?? t] : isCopy ? [] : [t];
  const asked = new Set(isNull && !found ? first : optional || isNull ? [...first, base] : first);
  const hadNone = [...asked].every((type) => {
    const isUnsettled = type !== goal.type;
    const how = { now: found, goal, skipsStd, isUnsettled, isCopy };
    return notePrevious(ctx, { typeclass: tc, type }, how);
  });
  // Only a program for this version has a generic one.
  return isNew || (isCopy && hadNone && !found?.instance.resolved.generic);
}

/**
 * The type that has the members of `goal`, a part of the type `t`. Undefined if the checker has
 * none, as for the `X | null` of an optional field.
 */
export function typeOfGoal(
  { typeChecker: checker }: MacroContext,
  goal: Goal,
  t: ts.Type
): ts.Type | undefined {
  const { members, type } = goal;
  if (type) return type;
  const isIt = (other: ts.Type): boolean => {
    const all = membersOf(other);
    return all.length === members.length && all.every((m) => members.includes(m));
  };
  return [t, checker.getNonNullableType(t), checker.getBaseTypeOfLiteralType(members[0])].find(
    isIt
  );
}

// remove-in 0.7.0: this and its calls, with TS9054
/** Notes what 0.5.0 used for a field, if that is another instance than `now`. Returns whether it had none. */
export function notePrevious(
  ctx: MacroContext,
  sought: InstanceType,
  {
    now,
    nowText,
    goal = goalOf(sought.type),
    skipsStd = false,
    isUnsettled = false,
    isCopy = false,
  }: Partial<Pick<FieldChange, "now" | "nowText" | "goal">> &
    Pick<FieldLookup, "skipsStd" | "isCopy"> & {
      /** 0.5.0 asked for another type than `now` is for. */
      readonly isUnsettled?: boolean;
    }
): boolean {
  const { field, changes } = progress;
  if (progress.without) return false;
  const previous = previousAnswer(ctx, sought, now, {
    within: progress.at,
    isUnsettled,
    match: isCopy ? "assignable" : undefined,
  });
  if (previous === "none") return true;
  // Of std's own, the derive does the same in place.
  if (previous === "the same" || (!now && skipsStd && previous.isStd)) return false;
  if (!changes.some((c) => c.field === field && c.previous.identity === previous.identity)) {
    changes.push({ field, type: sought.type, goal, previous, now, nowText });
  }
  return false;
}

/** Why {@link fieldInstance} found none for `type`, when that was the last it was asked for. */
export function lastMissed(type: ts.Type): Failure | undefined {
  const { missed } = progress;
  return missed?.sought.type === type ? missed : undefined;
}

/** For a field that the derive can't handle in place, when {@link fieldInstance} found none for `type`. */
export function missedField(type: ts.Type): FieldFailure {
  return new FieldFailure(progress.field, lastMissed(type)!);
}

// ============================================================================
// Lookups of other types by the derives that use no generic instances yet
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
 * {@link FieldFailure} for a tie, but not between std's own: whichever it is,
 * the derive does the same in place.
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
  const { best, tie } = choose(ctx, near.length > 0 ? near : all);
  if (tie && !tie.every((i) => i.isStd)) {
    const covers = !candidates.some((c) => c.sameTypeIdentity);
    const sought = { typeclass: tc, type: t };
    const failure: Failure = { why: "ambiguous", candidates: tie, covers, sought, steps: [] };
    throw new FieldFailure(progress.field, failure);
  }
  return best.instance.resolved;
}

/** Records that a field uses `resolved` for a value of type `t`. */
export function recordFound(
  ctx: MacroContext,
  tc: TypeclassRef,
  t: ts.Type,
  resolved: ResolvedInstance,
  inPlace: boolean
): Found {
  const instance = asPlaced(ctx, tc, resolved);
  const fit: Fit = isFor(ctx, t, resolved.declaredFor ?? resolved.forType) ? 3 : 1;
  const found: Found = { sought: { typeclass: tc, type: t }, instance, fit, needs: [] };
  recordUse(ctx, tc, t, found, goalOf(t), {
    isNew: false,
    inPlace: () => inPlace,
    skipsStd: false,
  });
  return found;
}
