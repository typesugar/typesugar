/**
 * What a derive says of the instances that its fields use (PEP-073): TS9052
 * when two fit equally well, TS9053 when one came with an import made for
 * something else, and TS9109 when `Eq` uses one and `Hash` doesn't.
 *
 * TS9054, for the upgrade from 0.5, is in `field-changes.ts`.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { TS9053, TS9109 } from "@typesugar/core";
import { adviceFor, alone, isSameTarget, type Target, type Use } from "./advice.js";
import { reportFieldChanges } from "./field-changes.js";
import type { DerivationResult } from "./auto-derive.js";
import { typeOfGoal, type FieldChange, type FieldUse } from "./field-instances.js";
import {
  foundText,
  isTakenApart,
  nameOf,
  placed,
  type BroughtIn,
  type Part,
  type PlacedInstance,
} from "./instance-lookup.js";
import {
  betterMatchNote,
  isBetterMatch,
  keepBroughtIn,
  listed,
  placeOf,
  reportAmbiguous,
  reportBroughtInPart,
  stepNotes,
} from "./instance-messages.js";
import { findShippedInstance, instancesInScope } from "./instance-resolver.js";
import { sameTypeclassRef, STD_EQ, STD_HASH, type TypeclassRef } from "./typeclass-identity.js";

/** How the messages say that a typeclass's instance handles a field. Only words: by its name. */
const HANDLED: Partial<Record<string, string>> = {
  Eq: "compared",
  Ord: "ordered",
  Hash: "hashed",
  Show: "shown",
  Clone: "copied",
  Debug: "printed",
  Json: "written",
  Default: "filled in",
  TypeGuard: "checked",
  Semigroup: "combined",
  Monoid: "combined",
};

/** `compared by`. */
export function handledBy({ name }: TypeclassRef): string {
  return `${HANDLED[name] ?? "handled"} by`;
}

/** `type` as the messages write it, without the `null` and `undefined` that a derive takes apart. */
export function fieldTypeText({ typeChecker }: MacroContext, { type }: { type: ts.Type }): string {
  return typeChecker.typeToString(typeChecker.getNonNullableType(type));
}

/** Whether a derive compares a value of type `type` with one `===`, if it does so in place. */
export function isComparedWhole({ typeChecker }: MacroContext, type: ts.Type): boolean {
  const present = typeChecker.getNonNullableType(type);
  const members = present.isUnion() ? present.types : [present];
  return !members.some((t) => typeChecker.isArrayType(t) || typeChecker.isTupleType(t));
}

/** What a derivation says of the instances that its fields use. */
export interface FieldReport {
  readonly fieldUses?: readonly FieldUse[];
  // remove-in 0.7.0: this, with TS9054
  readonly fieldChanges?: readonly FieldChange[];
  /** Derives it again. Undefined if that fails. */
  readonly again?: () => FieldReport | undefined;
}

/** Another instance than 0.5 used, one that isn't the same under another name. */
export function isChanged(change: FieldChange, uses: readonly FieldUse[]): boolean {
  // One for `A | null` gave way to that for `A`.
  const now = change.now ?? uses.find((u) => u.field === change.field)?.found;
  return now?.instance.identity !== change.previous.identity;
}

/**
 * Asks the derivation again, with a line that a message would give: do `fields` use `target` then,
 * and not `now`? Without a target, or with std's own, the derive handles their values in place.
 */
export function fieldsGet(
  { fieldUses: before = [], again }: FieldReport,
  fields: readonly { readonly field: string }[],
  now: PlacedInstance["identity"] | undefined,
  /** Is there still something to say of the field? */
  isLeft: (then: FieldReport, field: string, target?: Target) => boolean
): Use["gets"] {
  return (target) => {
    const then = again?.();
    if (!then) return false;
    const { fieldUses: uses = [] } = then;
    return fields.every(({ field }) => {
      const own = uses.filter((u) => u.field === field);
      const had = new Set(
        before.flatMap((u) => (u.field === field ? u.found.instance.identity : []))
      );
      const isInPlace = own.every(
        ({ found: { instance } }) => instance.identity !== now && had.has(instance.identity)
      );
      const has =
        (!!target && own.some((u) => isSameTarget(u.found, target))) ||
        ((!target || target.instance.isStd) && isInPlace);
      return has && !isLeft(then, field, target);
    });
  };
}

/** Would TS9053 say that `field` uses `target`, and that it came with another import? */
const isBroughtIn = (
  { fieldUses = [] }: FieldReport,
  field: string,
  target: Target | undefined
): boolean =>
  fieldUses.some(
    (u) =>
      u.field === field && !!u.instead && u.found.instance.identity === target?.instance.identity
  );

/**
 * How to go back to what the derive does in place for the type that `instance`
 * is for: with std's own instance, if it has one. Undefined if it doesn't.
 */
export function declareShipped(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { resolved }: PlacedInstance,
  to: string,
  gets: Use["gets"]
): string | undefined {
  const type = resolved.declaredFor ?? resolved.forType;
  const shipped = findShippedInstance(ctx, typeclass, type)?.resolved;
  if (!shipped) return undefined;
  const inScope = instancesInScope(ctx, typeclass).find((i) => i.origin === shipped.origin);
  const target = placed(ctx, typeclass, inScope ?? { detectedVia: "impl-tag", ...shipped });
  return adviceFor(ctx, { typeclass, types: [type], gets }, alone(target), { to }, ["declare"])
    ?.help;
}

const fieldIs = (field: string): string => `The field is \`${field}\``;

/** TS9052, if the derivation stopped at two instances that fit a field equally well. */
export function reportAmbiguousField(
  ctx: MacroContext,
  at: ts.Node,
  { failedFields = [] }: DerivationResult
): boolean {
  for (const { field, failure } of failedFields) {
    if (failure?.why !== "ambiguous") continue;
    reportAmbiguous(ctx, at, failure, [fieldIs(field), ...stepNotes(ctx, failure.steps)]);
    return true;
  }
  return false;
}

/** `uses` in groups of one instance, in their order. */
export function byInstance(uses: readonly FieldUse[]): FieldUse[][] {
  const groups = new Map<PlacedInstance["identity"], FieldUse[]>();
  for (const use of uses) {
    const { identity } = use.found.instance;
    groups.set(identity, [...(groups.get(identity) ?? []), use]);
  }
  return [...groups.values()];
}

/** The fields of `uses`: `` `a`, `b` and `c` ``. */
export function fieldNames(uses: readonly { readonly field: string }[]): {
  names: string;
  isOne: boolean;
} {
  const all = [...new Set(uses.map((u) => `\`${u.field}\``))];
  return { names: listed(all), isOne: all.length === 1 };
}

/** `` `a` and `b` are``. */
export function fieldsAre(uses: readonly { readonly field: string }[]): string {
  const { names, isOne } = fieldNames(uses);
  return `${names} ${isOne ? "is" : "are"}`;
}

/**
 * The types whose derived instances have had their warnings, by the typeclass.
 * Each `summon<Eq<Money>>()` derives it again, with the same fields, and one
 * warning is enough. Live state, read only while its file is transformed.
 */
const reported = new WeakMap<object, Map<ts.Type, Set<ts.Symbol | string>>>();

function isFirstReport(ctx: MacroContext, typeclass: TypeclassRef, type: ts.Type): boolean {
  const types = reported.get(ctx) ?? new Map<ts.Type, Set<ts.Symbol | string>>();
  reported.set(ctx, types);
  const typeclasses = types.get(type) ?? new Set();
  types.set(type, typeclasses);
  const key = typeclass.symbol ?? typeclass.name;
  if (typeclasses.has(key)) return false;
  typeclasses.add(key);
  return true;
}

/** The warnings for a derived instance of `typeclass` for `type`: once in a file. */
export function reportFieldUses(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type,
  report: FieldReport
): void {
  const { fieldUses: uses = [] } = report;
  if (!isFirstReport(ctx, typeclass, type)) return;
  const broughtIn = uses.filter((u) => u.instead);
  for (const group of byInstance(broughtIn)) reportBroughtIn(ctx, at, typeclass, group, report);
  const parts = new Set(broughtIn.map((u) => u.found.instance.identity));
  for (const { field, parts: all } of uses) {
    for (const part of all) {
      const { identity } = part.found.instance;
      const gets = partGets(report, field, part);
      if (!parts.has(identity)) reportBroughtInPart(ctx, at, part, gets, [fieldIs(field)]);
      parts.add(identity);
    }
  }
  // remove-in 0.7.0: this call, with TS9054 for derived fields
  reportFieldChanges(ctx, at, typeclass, report);
  reportHashApart(ctx, at, typeclass, type, uses);
}

/** Asks the derivation again: is `target` the part of `field` that `part` is now? */
function partGets({ again }: FieldReport, field: string, { found }: BroughtIn): Use["gets"] {
  const { typeclass, type } = found.sought;
  const isIt = (part: Part): boolean =>
    !isTakenApart(part) &&
    part.sought.type === type &&
    sameTypeclassRef(part.sought.typeclass, typeclass);
  const all = (part: Part): Part[] => [
    part,
    ...(isTakenApart(part) ? [] : part.needs.flatMap(all)),
  ];
  return (target) => {
    const uses = again?.()?.fieldUses?.filter((u) => u.field === field) ?? [];
    const now = uses.flatMap((u) => all(u.found)).filter(isIt);
    const isLeft = uses.some((u) => u.parts.some((p) => isIt(p.found)));
    return !!target && !isLeft && now.length > 0 && now.every((part) => isSameTarget(part, target));
  };
}

/** What the derive would do for a field without the import, and how to have that. */
function insteadOf(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  use: FieldUse,
  report: FieldReport
): { not: string; help?: string } {
  const { instead } = use;
  const { instance } = use.found;
  const isEq = typeclass.name === "Eq";
  const gets = fieldsGet(report, [use], instance.identity, isBroughtIn);
  if (instead === undefined || instead === "in place") {
    const isWhole = isComparedWhole(ctx, use.type);
    const to = `To use ${isEq ? "===" : "that"}`;
    return {
      not: !isEq ? "by the derive itself" : isWhole ? "with ===" : "element by element",
      help:
        declareShipped(ctx, typeclass, instance, to, gets) ??
        adviceFor(ctx, { typeclass, types: [], gets }, undefined, { to, now: instance }, ["untag"])
          ?.help,
    };
  }
  const words = { to: `To use ${foundText(instead)}`, now: instance };
  return {
    not: `${isEq ? "with" : "by"} ${nameOf(instead.instance)}`,
    help: adviceFor(ctx, useOf(ctx, typeclass, use, gets), instead, words)?.help,
  };
}

/** The lookup of `use`, for a line that says what to write instead. */
function useOf(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { type, goal }: FieldUse,
  gets: Use["gets"]
): Use {
  return { typeclass, types: [typeOfGoal(ctx, goal, type)], gets };
}

/** TS9053: one instance came with an import made for something else, and changes these fields. */
function reportBroughtIn(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[],
  report: FieldReport
): void {
  const [first] = uses;
  const { found, instead } = first;
  const { instance } = found;
  const gets = fieldsGet(report, uses, undefined, isBroughtIn);
  const keep = keepBroughtIn(ctx, useOf(ctx, typeclass, first, gets), found);
  const { names, isOne } = fieldNames(uses);
  const verb =
    typeclass.name === "Eq"
      ? `${isOne ? "compares" : "compare"} with`
      : `${isOne ? "is" : "are"} ${handledBy(typeclass)}`;
  const all = uses.map((use) => ({ use, ...insteadOf(ctx, typeclass, use, report) }));
  const [{ not }] = all;
  const builder = ctx
    .diagnostic(TS9053)
    .at(at)
    .withArgs({
      fields: names,
      uses: verb,
      instance: nameOf(instance),
      module: placeOf(instance),
      instead: not,
    });
  for (const other of new Set(all.map((a) => a.not))) {
    const same = all.filter((a) => a.not === other).map((a) => a.use);
    if (other !== not) builder.note(`For ${fieldNames(same).names}, it is not ${other}`);
  }
  const isBetter = typeof instead === "object" && isBetterMatch(found, instead);
  builder
    .note(
      isBetter
        ? betterMatchNote(ctx, found)
        : `A derive uses the instance in scope for a field, however it was imported`
    )
    .help(...new Set([keep, ...all].flatMap((a) => a?.help ?? [])))
    .fix(keep?.fix)
    .emit();
}

/**
 * The fields that the `Eq` and the `Hash` derived in a file handle by an
 * instance, for each type. Live state, read only while that file is transformed,
 * so by its context: the second of the two derives finds the first, in whichever
 * order they are written.
 */
const derivedPairs = new WeakMap<
  object,
  Map<ts.Type, { readonly eq?: readonly FieldUse[]; readonly hash?: readonly FieldUse[] }>
>();

/** TS9109: a type's `Eq` uses an instance for a field, and its `Hash` doesn't. Both are std's, by declaration. */
function reportHashApart(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type,
  uses: readonly FieldUse[]
): void {
  const isEq = sameTypeclassRef(typeclass, STD_EQ);
  if (!isEq && !sameTypeclassRef(typeclass, STD_HASH)) return;
  const pairs = derivedPairs.get(ctx) ?? new Map();
  derivedPairs.set(ctx, pairs);
  const pair = { ...pairs.get(type), ...(isEq ? { eq: uses } : { hash: uses }) };
  pairs.set(type, pair);
  if (!pair.eq || !pair.hash) return;
  const own = (all: readonly FieldUse[]): FieldUse[] => all.filter((u) => !u.found.instance.isStd);
  const hashed = new Set(own(pair.hash).map((u) => u.field));
  for (const group of byInstance(own(pair.eq).filter((u) => !hashed.has(u.field)))) {
    const types = new Set(group.map((u) => `a Hash<${fieldTypeText(ctx, u)}>`));
    const each = types.size > 1 ? ", each" : "";
    ctx
      .diagnostic(TS9109)
      .at(at)
      .withArgs({ fields: fieldsAre(group), instance: nameOf(group[0].found.instance) })
      .note(
        "Two equal values can then have different hashes, and a HashMap doesn't find one by the other"
      )
      .help(
        `Declare ${[...types].join(" and ")}${each} with an @impl tag, that gives equal values equal hashes`
      )
      .emit();
  }
}
