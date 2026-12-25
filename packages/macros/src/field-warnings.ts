/**
 * What a derive says of the instances that its fields use (PEP-073): TS9052
 * when two fit equally well, TS9053 when one came with an import made for
 * something else, and TS9109 when `Eq` uses one and `Hash` doesn't.
 *
 * TS9054, for the upgrade from 0.5, is in `field-changes.ts`.
 */

import * as ts from "typescript";
import type { DiagnosticFix, FixEdit, MacroContext } from "@typesugar/core";
import { importEdit, TS9052, TS9053, TS9109, topLevelNames } from "@typesugar/core";
import { freeInstanceName } from "./derived-in-place.js";
import { reportFieldChanges } from "./field-changes.js";
import {
  isDefaultExport,
  nameOf,
  type AmbiguousField,
  type FieldInstance,
  type FieldUse,
} from "./field-instances.js";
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

/** The line that makes `value` the instance of the file for a type. */
export function declarationOf(
  ctx: MacroContext,
  typeclass: Pick<TypeclassRef, "name">,
  type: string,
  value: string
): string {
  let name = freeInstanceName(ctx, typeclass.name, type);
  if (name === value) name = `my${name[0].toUpperCase()}${name.slice(1)}`;
  return `/** @impl */ const ${name}: ${typeclass.name}<${type}> = ${value};`;
}

/**
 * How to go back to what the derive does in place for the type that `instance`
 * is for: with std's own instance, if it has one. Undefined if it doesn't.
 */
export function declareShipped(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { resolved }: FieldInstance
): string | undefined {
  const type = resolved.declaredFor ?? resolved.forType;
  const shipped = findShippedInstance(ctx, typeclass, type);
  if (!shipped) return undefined;
  const line = declarationOf(ctx, typeclass, ctx.typeChecker.typeToString(type), shipped.name);
  const isImported = topLevelNames(ctx.sourceFile).has(shipped.name);
  return `${isImported ? "" : `import { ${shipped.name} } from "${shipped.module}" and `}declare: ${line}`;
}

/** Where an instance comes from: `"./bag.js"`, or `main.ts:3` in the file itself. */
function placeOf({ resolved }: FieldInstance): string {
  const { importSpecifier, origin, source } = resolved;
  if (source !== "local-scope" && importSpecifier) return `"${importSpecifier}"`;
  if (!origin) return "this file";
  const file = origin.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(origin.getStart(file));
  return `${file.fileName.replace(/^.*[\\/]/, "")}:${line + 1}`;
}

const COUNTS = ["No", "One", "Two", "Three", "Four"];

/** TS9052, for a derive that stopped at `e`. */
export function reportAmbiguousField(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: Pick<TypeclassRef, "name">,
  e: AmbiguousField
): void {
  const { typeChecker } = ctx;
  const { candidates } = e;
  const type = fieldTypeText(ctx, e);
  const all = candidates.length === 2 ? "both" : "all";
  const listed = candidates.map((c) => `${nameOf(c)} (${placeOf(c)})`);
  const names = `${listed.slice(0, -1).join(", ")} and ${listed[listed.length - 1]}`;
  const types = new Set(
    candidates.map(({ resolved: r }) => typeChecker.typeToString(r.declaredFor ?? r.forType))
  );
  const { place } = candidates[0];
  const [came, help] =
    place === 1
      ? [
          "are in this file",
          candidates[0].tagged
            ? "Remove the @impl tag from all but the one to use"
            : "Add /** @impl */ above the one to use",
        ]
      : place === 2
        ? [
            "are imported by name",
            `Declare the one to use in this file, such as ` +
              declarationOf(ctx, typeclass, type, nameOf(candidates[0])),
          ]
        : ["came with an import of something else", "Import the one to use by name"];
  ctx
    .diagnostic(TS9052)
    .at(at)
    .withArgs({
      count: COUNTS[candidates.length] ?? candidates.length,
      typeclass: typeclass.name,
      type,
    })
    .note(`The field is \`${e.field}\``)
    .note(`${names} are ${all} for ${[...types].join(" and ")}, and ${all} ${came}`)
    .help(help)
    .emit();
}

/** `uses` in groups of one instance, in their order. */
export function byInstance(uses: readonly FieldUse[]): FieldUse[][] {
  const groups = new Map<FieldInstance["identity"], FieldUse[]>();
  for (const use of uses) {
    const { identity } = use.instance;
    groups.set(identity, [...(groups.get(identity) ?? []), use]);
  }
  return [...groups.values()];
}

/** The fields of `uses`: `` `a`, `b` and `c` ``. */
export function fieldNames(uses: readonly FieldUse[]): { names: string; isOne: boolean } {
  const all = [...new Set(uses.map((u) => `\`${u.field}\``))];
  const last = all[all.length - 1];
  const isOne = all.length === 1;
  return { names: isOne ? last : `${all.slice(0, -1).join(", ")} and ${last}`, isOne };
}

/** `` `a` and `b` are``. */
export function fieldsAre(uses: readonly FieldUse[]): string {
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
  uses: readonly FieldUse[]
): void {
  if (!isFirstReport(ctx, typeclass, type)) return;
  for (const group of byInstance(uses.filter((u) => u.instead))) {
    reportBroughtIn(ctx, at, typeclass, group);
  }
  // remove-in 0.7.0: this call, with TS9054 for derived fields
  reportFieldChanges(ctx, at, typeclass, uses);
  reportHashApart(ctx, at, typeclass, type, uses);
}

/** What the derive would do for a field without the import, and how to have that. */
function insteadOf(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  use: FieldUse
): { not: string; help?: string } {
  const { instance, instead, isExact } = use;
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
  const isFarther = instead.isExact === isExact && instead.instance.place > 2;
  return {
    not: `${isEq ? "with" : "by"} ${other}`,
    help: isFarther
      ? `To use ${other}, import it by name`
      : `To use ${other}, declare: ${declarationOf(ctx, typeclass, fieldTypeText(ctx, use), other)}`,
  };
}

/** TS9053: one instance came with an import made for something else, and changes these fields. */
function reportBroughtIn(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[]
): void {
  const [{ instance, instead, isExact }] = uses;
  const { exportName, importSpecifier } = instance.resolved;
  const isDefault = isDefaultExport(instance.resolved);
  const imported = isDefault ? nameOf(instance) : exportName.split(".")[0];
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
  const isBetter = isExact && typeof instead === "object" && !instead.isExact;
  builder
    .note(
      isBetter
        ? `${nameOf(instance)} is for exactly ${fieldTypeText(ctx, uses[0])}. The best match wins, however it was imported`
        : `A derive uses the instance in scope for a field, however it was imported`
    )
    .help(
      isDefault && importSpecifier
        ? `To keep it, import it: import ${imported} from "${importSpecifier}"`
        : `To keep it, import ${imported} by name`,
      ...new Set(all.flatMap((a) => a.help ?? []))
    )
    .fix(importSpecifier ? importByName(ctx, imported, importSpecifier, isDefault) : undefined)
    .emit();
}

function importByName(
  ctx: MacroContext,
  name: string,
  module: string,
  isDefault: boolean
): DiagnosticFix | undefined {
  if (topLevelNames(ctx.sourceFile).has(name)) return undefined;
  const edit: FixEdit | undefined = importEdit(ctx.sourceFile, module, [{ name, isDefault }]);
  if (!edit) return undefined;
  return {
    id: "import-instance",
    description: `Import ${name} from "${module}"`,
    preferred: true,
    safe: true,
    edits: [edit],
  };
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
