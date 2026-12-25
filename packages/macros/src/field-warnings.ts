/**
 * What a derive says of the instances that its fields use (PEP-073): TS9052
 * when two fit equally well, TS9053 when one came with an import made for
 * something else, and TS9109 when `Eq` uses one and `Hash` doesn't.
 *
 * TS9054, for the upgrade from 0.5, is in `field-changes.ts`.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { TS9053, TS9109, topLevelNames } from "@typesugar/core";
import { reportFieldChanges } from "./field-changes.js";
import type { AmbiguousField, FieldChange, FieldUse } from "./field-instances.js";
import { foundText, nameOf, type PlacedInstance } from "./instance-lookup.js";
import {
  betterMatchNote,
  declarationOf,
  isBetterMatch,
  keepBroughtIn,
  listed,
  placeOf,
  reportAmbiguous,
  reportBroughtInPart,
  stepNotes,
} from "./instance-messages.js";
import { findShippedInstance } from "./instance-resolver.js";
import type { TypeclassRef } from "./typeclass-identity.js";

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

/**
 * How to go back to what the derive does in place for the type that `instance`
 * is for: with std's own instance, if it has one. Undefined if it doesn't.
 */
export function declareShipped(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { resolved }: PlacedInstance
): string | undefined {
  const type = resolved.declaredFor ?? resolved.forType;
  const shipped = findShippedInstance(ctx, typeclass, type);
  if (!shipped) return undefined;
  const line = declarationOf(ctx, typeclass, ctx.typeChecker.typeToString(type), shipped.name);
  const isImported = topLevelNames(ctx.sourceFile).has(shipped.name);
  return `${isImported ? "" : `import { ${shipped.name} } from "${shipped.module}" and `}declare: ${line}`;
}

const fieldIs = (field: string): string => `The field is \`${field}\``;

/** TS9052, for a derive that stopped at `e`. */
export function reportAmbiguousField(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  e: AmbiguousField
): void {
  reportAmbiguous(ctx, at, typeclass, e.type, e.candidates, {
    notes: [fieldIs(e.field), ...stepNotes(ctx, e.steps)],
    covers: e.covers,
  });
}

/** `uses` in groups of one instance, in their order. */
export function byInstance(uses: readonly FieldUse[]): FieldUse[][] {
  const groups = new Map<PlacedInstance["identity"], FieldUse[]>();
  for (const use of uses) {
    const { identity } = use.instance;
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

/** What a derivation says of the instances that its fields use. */
export interface FieldReport {
  readonly fieldUses?: readonly FieldUse[];
  readonly fieldChanges?: readonly FieldChange[];
}

/** The warnings for a derived instance of `typeclass` for `type`: once in a file. */
export function reportFieldUses(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type,
  { fieldUses: uses = [], fieldChanges = [] }: FieldReport
): void {
  if (!isFirstReport(ctx, typeclass, type)) return;
  const broughtIn = uses.filter((u) => u.instead);
  for (const group of byInstance(broughtIn)) reportBroughtIn(ctx, at, typeclass, group);
  const parts = new Set(broughtIn.map((u) => u.instance.identity));
  for (const { field, parts: all } of uses) {
    for (const part of all) {
      const { identity } = part.found.instance;
      if (!parts.has(identity)) reportBroughtInPart(ctx, at, part, [fieldIs(field)]);
      parts.add(identity);
    }
  }
  // remove-in 0.7.0: this call, with TS9054 for derived fields
  reportFieldChanges(ctx, at, typeclass, uses, fieldChanges);
  reportHashApart(ctx, at, typeclass, type, uses);
}

/** What the derive would do for a field without the import, and how to have that. */
function insteadOf(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  use: FieldUse
): { not: string; help?: string } {
  const { found, instance, instead } = use;
  const isEq = typeclass.name === "Eq";
  if (instead === undefined || instead === "in place") {
    const isWhole = isComparedWhole(ctx, use.type);
    const declare = declareShipped(ctx, typeclass, instance);
    return {
      not: !isEq ? "by the derive itself" : isWhole ? "with ===" : "element by element",
      help: declare && `To use ${isEq ? "===" : "that"}, ${declare}`,
    };
  }
  const other = nameOf(instead.instance);
  const isFarther = !isBetterMatch(found, instead.found) && instead.instance.place > 2;
  return {
    not: `${isEq ? "with" : "by"} ${other}`,
    help: isFarther
      ? `To use ${other}, import it by name`
      : `To use ${other}, declare: ${declarationOf(ctx, typeclass, fieldTypeText(ctx, use), foundText(instead.found))}`,
  };
}

/** TS9053: one instance came with an import made for something else, and changes these fields. */
function reportBroughtIn(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[]
): void {
  const [{ found, instance, instead }] = uses;
  const { help, fix } = keepBroughtIn(ctx, instance, nameOf(instance));
  const { names, isOne } = fieldNames(uses);
  const verb =
    typeclass.name === "Eq"
      ? `${isOne ? "compares" : "compare"} with`
      : `${isOne ? "is" : "are"} ${handledBy(typeclass)}`;
  const all = uses.map((use) => ({ use, ...insteadOf(ctx, typeclass, use) }));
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
  const isBetter = typeof instead === "object" && isBetterMatch(found, instead.found);
  builder
    .note(
      isBetter
        ? betterMatchNote(ctx, found)
        : `A derive uses the instance in scope for a field, however it was imported`
    )
    .help(help, ...new Set(all.flatMap((a) => a.help ?? [])))
    .fix(fix)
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
  Map<ts.Type, Partial<Record<string, readonly FieldUse[]>>>
>();

/** TS9109: a type's `Eq` uses an instance for a field, and its `Hash` doesn't. */
function reportHashApart(
  ctx: MacroContext,
  at: ts.Node,
  { name }: TypeclassRef,
  type: ts.Type,
  uses: readonly FieldUse[]
): void {
  if (name !== "Eq" && name !== "Hash") return;
  const pairs = derivedPairs.get(ctx) ?? new Map();
  derivedPairs.set(ctx, pairs);
  const pair = { ...pairs.get(type), [name]: uses };
  pairs.set(type, pair);
  if (!pair.Eq || !pair.Hash) return;
  const own = (all: readonly FieldUse[]): FieldUse[] => all.filter((u) => !u.instance.isStd);
  const hashed = new Set(own(pair.Hash).map((u) => u.field));
  for (const group of byInstance(own(pair.Eq).filter((u) => !hashed.has(u.field)))) {
    const types = new Set(group.map((u) => `a Hash<${fieldTypeText(ctx, u)}>`));
    const each = types.size > 1 ? ", each" : "";
    ctx
      .diagnostic(TS9109)
      .at(at)
      .withArgs({ fields: fieldsAre(group), instance: nameOf(group[0].instance) })
      .note(
        "Two equal values can then have different hashes, and a HashMap doesn't find one by the other"
      )
      .help(
        `Declare ${[...types].join(" and ")}${each} with an @impl tag, that gives equal values equal hashes`
      )
      .emit();
  }
}
