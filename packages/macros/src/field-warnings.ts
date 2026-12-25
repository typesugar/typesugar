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
import { suggestedInstanceName } from "./derived-in-place.js";
import { reportFieldChanges } from "./field-changes.js";
import {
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
  const taken = topLevelNames(ctx.sourceFile);
  let name = suggestedInstanceName(typeclass.name, type);
  if (name === value || taken.has(name)) name = `my${name[0].toUpperCase()}${name.slice(1)}`;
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

/** The warnings for a derived instance of `typeclass` for `type`. */
export function reportFieldUses(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type,
  uses: readonly FieldUse[]
): void {
  for (const use of uses) if (use.instead) reportBroughtIn(ctx, at, typeclass, use);
  // remove-in 0.7.0: this call, with TS9054 for derived fields
  reportFieldChanges(ctx, at, typeclass, uses);
  reportHashApart(ctx, at, typeclass, type, uses);
}

/** TS9053: the instance came with an import made for something else, and changes the answer. */
function reportBroughtIn(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  use: FieldUse
): void {
  const { instance, instead, field, isExact } = use;
  if (!instead) return;
  const { exportName, importSpecifier } = instance.resolved;
  const isEq = typeclass.name === "Eq";
  const type = fieldTypeText(ctx, use);
  const [imported] = exportName.split(".");
  const helps = [`To keep it, import ${imported} by name`];
  let not: string;
  if (instead === "in place") {
    const isWhole = isComparedWhole(ctx, use.type);
    not = !isEq ? "by the derive itself" : isWhole ? "with ===" : "element by element";
    const declare = declareShipped(ctx, typeclass, instance);
    if (declare) helps.push(`To use ${isEq ? "===" : "that"}, ${declare}`);
  } else {
    const other = nameOf(instead.instance);
    not = `${isEq ? "with" : "by"} ${other}`;
    const isFarther = instead.isExact === isExact && instead.instance.place > 2;
    helps.push(
      isFarther
        ? `To use ${other}, import it by name`
        : `To use ${other}, declare: ${declarationOf(ctx, typeclass, type, other)}`
    );
  }
  const isBetter = isExact && instead !== "in place" && !instead.isExact;
  ctx
    .diagnostic(TS9053)
    .at(at)
    .withArgs({
      field,
      uses: isEq ? "compares with" : `is ${handledBy(typeclass)}`,
      instance: nameOf(instance),
      module: placeOf(instance),
      instead: not,
    })
    .note(
      isBetter
        ? `${nameOf(instance)} is for exactly ${type}. The best match wins, however it was imported`
        : `A derive uses the instance in scope for a field, however it was imported`
    )
    .help(...helps)
    .fix(importSpecifier ? importByName(ctx, imported, importSpecifier) : undefined)
    .emit();
}

function importByName(ctx: MacroContext, name: string, module: string): DiagnosticFix | undefined {
  if (topLevelNames(ctx.sourceFile).has(name)) return undefined;
  const edit: FixEdit | undefined = importEdit(ctx.sourceFile, module, [{ name }]);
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
  for (const { field, instance, type } of own(pair.Eq)) {
    if (hashed.has(field)) continue;
    const text = fieldTypeText(ctx, { type });
    ctx
      .diagnostic(TS9109)
      .at(at)
      .withArgs({ field, instance: nameOf(instance) })
      .note(
        "Two equal values can then have different hashes, and a HashMap doesn't find one by the other"
      )
      .help(`Declare a Hash<${text}> that gives equal values equal hashes, with an @impl tag`)
      .emit();
  }
}
