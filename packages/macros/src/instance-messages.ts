/**
 * What the messages about an instance say (PEP-073): why there is none
 * (TS9001), that two fit equally well (TS9052), that one came with an import
 * made for something else (TS9053), and which values only lack a tag.
 */

import * as ts from "typescript";
import type { DiagnosticFix, FixEdit, MacroContext } from "@typesugar/core";
import {
  importEdit,
  packageNameOfSourceFile,
  packageVersionOfSourceFile,
  TS9001,
  TS9052,
  TS9053,
  topLevelNames,
} from "@typesugar/core";
import { freeInstanceName } from "./derived-in-place.js";
import type { InstanceType } from "./generic-instance.js";
import { missingInstancesFix, ownedDeclaration, type DeriveForFix } from "./instance-fixes.js";
import {
  broughtIn,
  foundText,
  isDefaultExport,
  nameOf,
  untaggedInstances,
  type BroughtIn,
  type Failure,
  type Found,
  type PlacedInstance,
  type Step,
} from "./instance-lookup.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** `Eq<Set<Money>>`. */
export function soughtText(ctx: MacroContext, { typeclass, type }: InstanceType): string {
  return `${typeclass.name}<${ctx.typeChecker.typeToString(type)}>`;
}

// ============================================================================
// Words for an instance
// ============================================================================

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

/** Where a declaration is: `main.ts:3`. */
function lineOf(origin: ts.Node): string {
  const file = origin.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(origin.getStart(file));
  return `${file.fileName.replace(/^.*[\\/]/, "")}:${line + 1}`;
}

/** Where an instance comes from: `"./bag.js"`, or `main.ts:3` in the file itself. */
export function placeOf({ resolved }: PlacedInstance): string {
  const { importSpecifier, origin, source } = resolved;
  if (source !== "local-scope" && importSpecifier) return `"${importSpecifier}"`;
  return origin ? lineOf(origin) : "this file";
}

/** `a`, `a and b`, `a, b and c`. */
export function listed(all: readonly string[]): string {
  const last = all[all.length - 1];
  return all.length < 2 ? last : `${all.slice(0, -1).join(", ")} and ${last}`;
}

/** `eqSet, which needs Eq<Money>`: the way to what is missing. */
function stepNotes(ctx: MacroContext, steps: readonly Step[]): string[] {
  return steps.map(
    ({ sought, by, needs }) =>
      `${soughtText(ctx, sought)} uses ${nameOf(by)}, which needs ${soughtText(ctx, needs)}`
  );
}

// ============================================================================
// TS9052
// ============================================================================

const COUNTS = ["No", "One", "Two", "Three", "Four"];

/** TS9052: several instances fit `type` equally well, and are equally near. */
export function reportAmbiguous(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: Pick<TypeclassRef, "name">,
  type: string,
  candidates: readonly PlacedInstance[],
  notes: readonly string[]
): void {
  const all = candidates.length === 2 ? "both" : "all";
  const names = listed(candidates.map((c) => `${nameOf(c)} (${placeOf(c)})`));
  const types = new Set(
    candidates.map(({ resolved: r }) => ctx.typeChecker.typeToString(r.declaredFor ?? r.forType))
  );
  const { place } = candidates[0];
  const value = nameOf(candidates[0]);
  const isGeneric = candidates.some((c) => c.resolved.generic);
  const declare =
    "Declare the one to use in this file, such as " +
    declarationOf(ctx, typeclass, type, isGeneric ? `${value}(…)` : value);
  const [came, help] =
    place === 1
      ? [
          "are in this file",
          isGeneric ? declare : "Remove the @impl tag from all but the one to use",
        ]
      : place === 2
        ? ["are imported by name", declare]
        : place === 3
          ? ["came with an import of something else", "Import the one to use by name"]
          : [`come from ${placeOf(candidates[0])}`, "Import the one to use by name"];
  const builder = ctx
    .diagnostic(TS9052)
    .at(at)
    .withArgs({
      count: COUNTS[candidates.length] ?? candidates.length,
      typeclass: typeclass.name,
      type,
    });
  for (const note of notes) builder.note(note);
  builder
    .note(`${names} are ${all} for ${listed([...types])}, and ${all} ${came}`)
    .help(help)
    .emit();
}

// ============================================================================
// TS9053
// ============================================================================

/** How to keep an instance that came with an import made for something else. */
export function keepBroughtIn(
  ctx: MacroContext,
  { resolved }: PlacedInstance,
  name: string
): { help: string; fix?: DiagnosticFix } {
  const { exportName, importSpecifier } = resolved;
  const isDefault = isDefaultExport(resolved);
  const imported = isDefault ? name : exportName.split(".")[0];
  return {
    help:
      isDefault && importSpecifier
        ? `To keep it, import it: import ${imported} from "${importSpecifier}"`
        : `To keep it, import ${imported} by name`,
    fix: importSpecifier ? importByName(ctx, imported, importSpecifier, isDefault) : undefined,
  };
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

/** TS9053, for `summon` and `implicit()`: once for each instance that `found` is made of. */
export function reportBroughtInParts(ctx: MacroContext, at: ts.Node, found: Found): void {
  const reported = new Set<PlacedInstance["identity"]>();
  for (const part of broughtIn(ctx, found)) {
    const { identity } = part.found.instance;
    if (!reported.has(identity)) reportBroughtInPart(ctx, at, part);
    reported.add(identity);
  }
}

function reportBroughtInPart(
  ctx: MacroContext,
  at: ts.Node,
  { found, instead, parent }: BroughtIn
): void {
  const { instance, sought, fit } = found;
  const what = soughtText(ctx, sought);
  const type = ctx.typeChecker.typeToString(sought.type);
  const other = foundText(instead);
  const isBetter = isBetterMatch(found, instead);
  const { help, fix } = keepBroughtIn(ctx, instance, nameOf(instance));
  // As near as it can be by an import, and no better a match: then its name is enough.
  const isEnough = !isBetter && instead.instance.place > 2 && !instead.instance.resolved.generic;
  ctx
    .diagnostic(TS9053)
    .at(at)
    .withArgs({
      fields: parent ? `The ${what} that ${nameOf(parent.instance)} needs` : `This ${what}`,
      uses: "is",
      instance: nameOf(instance),
      module: placeOf(instance),
      instead: other,
    })
    .note(
      isBetter
        ? `${nameOf(instance)} is for ${fit === 3 && !instance.resolved.generic ? "exactly " : ""}` +
            `${ctx.typeChecker.typeToString(instance.resolved.forType)}. The best match wins, however it was imported`
        : `It is as good a match as ${nameOf(instead.instance)}, and nearer`
    )
    .help(
      help,
      isEnough
        ? `To use ${other}, import it by name`
        : `To use ${other}, declare: ${declarationOf(ctx, sought.typeclass, type, other)}`
    )
    .fix(fix)
    .emit();
}

/** Did the match decide between them, and not the distance? */
function isBetterMatch(found: Found, instead: Found): boolean {
  const { instance: a } = found;
  const { instance: b } = instead;
  return found.fit > instead.fit || (a.place >= b.place && a.place !== 4) || !!b.resolved.generic;
}

// ============================================================================
// TS9001
// ============================================================================

/** What a message says of a lookup that failed. */
export interface FailureText {
  readonly notes: readonly string[];
  /** What to do about it, if this says it all. */
  readonly help?: string;
}

/** Why there is no instance, for TS9001: the way to what failed, and that. */
export function failureText(ctx: MacroContext, failure: Failure): FailureText {
  const { sought, steps } = failure;
  const what = soughtText(ctx, sought);
  const notes = stepNotes(ctx, steps);
  switch (failure.why) {
    case "missing":
      if (steps.length > 0) notes.push(`${what} — no instance in scope`);
      break;
    case "loop":
      return {
        notes: [...notes, `${what} needs itself`],
        help: "Make the part that repeats a field: interface Node { kids: Map<string, Node> }",
      };
    case "endless":
      return {
        notes: [
          ...notes.slice(0, 3),
          `After ${steps.length} levels it still needs another: the type has no end`,
        ],
        help: "Write the type so that its parts get smaller, or declare an instance for the whole type",
      };
    case "alias": {
      const type = ctx.typeChecker.typeToString(sought.type);
      const end = failure.end.name;
      return {
        notes: [
          ...notes,
          `${type} stands for a use of ${end} that has to be made from its type arguments first`,
        ],
        help: `Write the ${end} out in place of ${type}, or declare an instance for ${type} with an @impl tag`,
      };
    }
    case "early": {
      const { origin } = failure.by.resolved;
      const name = nameOf(failure.by);
      return {
        notes: [
          ...notes,
          `${name} is made ${origin ? `at ${lineOf(origin)}` : "later"}, below this`,
        ],
        help: `Move the declaration of ${name.split(".")[0]} above this use`,
      };
    }
    case "ambiguous":
      break;
  }
  const untagged = untaggedText(ctx, sought);
  return { notes: [...notes, ...untagged.notes], help: untagged.help };
}

/** The values that would be the instance if they had a tag. */
export function untaggedText(ctx: MacroContext, sought: InstanceType): FailureText {
  const all = untaggedInstances(ctx, sought);
  if (all.length === 0) return { notes: [] };
  const what = soughtText(ctx, sought);
  const old = all.map((i) => oldPackageOf(ctx, i));
  const outdated = old.find((o) => o !== undefined);
  const notes = all.map((i, at) => {
    const isFunction = !!i.resolved.generic;
    const from = old[at];
    const { origin } = i.resolved;
    const place = origin && isOfProject(ctx, origin) ? lineOf(origin) : placeOf(i);
    return from
      ? `${nameOf(i)} in ${from.name} ${from.version} has no @impl tag. This version of typesugar needs one`
      : `${nameOf(i)} (${place}) ${isFunction ? "makes" : "is"} ${article(what)} ${what}, but has no ` +
          `@impl tag, so nothing uses it by itself`;
  });
  const [only, ...more] = all;
  const { origin } = only.resolved;
  const help = outdated
    ? `Update ${outdated.name} to its latest version`
    : more.length > 0
      ? "Tag the one to use: write /** @impl */ above it"
      : origin && isOfProject(ctx, origin)
        ? "Add /** @impl */ above it"
        : only.resolved.generic
          ? undefined
          : `Declare it here: ${declarationOf(ctx, sought.typeclass, ctx.typeChecker.typeToString(sought.type), nameOf(only))}`;
  return { notes, help };
}

/** What to say of a derivation that lacks instances for `types`: first those that lack only a tag. */
export function fieldsRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  derive: DeriveForFix | undefined
): FailureText & { readonly fix?: DiagnosticFix } {
  const texts = types.map((type) => (type ? untaggedText(ctx, { typeclass, type }) : undefined));
  const notes = [...new Set(texts.flatMap((t) => t?.notes ?? []))];
  const helps = [...new Set(texts.flatMap((t) => t?.help ?? []))];
  const rest = types.filter((_, i) => !texts[i]?.help);
  const { help, fix } = missingInstancesFix(ctx, typeclass, rest, derive);
  if (helps.length === 0) return { notes, help, fix };
  return { notes, help: [...helps, ...(help ? [help] : [])].join("\n    ") };
}

const article = (word: string): string => (/^[AEIOU]/.test(word) ? "an" : "a");

function isOfProject({ program }: MacroContext, origin: ts.Node): boolean {
  const file = origin.getSourceFile();
  return !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file);
}

/** The package of typesugar's own that declares the instance, if it is from before its instances had tags. */
function oldPackageOf(
  { program, sourceFile }: MacroContext,
  { resolved }: PlacedInstance
): { name: string; version: string } | undefined {
  const file = resolved.origin?.getSourceFile();
  const name = file && packageNameOfSourceFile(file);
  if (!name?.startsWith("@typesugar/") || !file!.isDeclarationFile) return undefined;
  if (name === packageNameOfSourceFile(sourceFile)) return undefined;
  if (file!.text.includes("@impl")) return undefined;
  return { name, version: packageVersionOfSourceFile(program, file!) ?? "" };
}

// ============================================================================
// A lookup that failed, as a whole
// ============================================================================

/** Could deriving the type give what `failure` didn't find? Not if something was found, and can't be used. */
export function isOnlyMissing({ why, steps }: Failure): boolean {
  return why === "missing" && steps.length === 0;
}

/**
 * The error for a lookup that `asked` for an instance at `at`: TS9052, or
 * TS9001 with the way to what is missing. `notes` come last. `derive` is what
 * the fix asks the derivation of a typeclass.
 */
export function reportFailure(
  ctx: MacroContext,
  at: ts.Node,
  asked: InstanceType,
  failure: Failure,
  derive: (typeclass: TypeclassRef) => DeriveForFix | undefined,
  notes: readonly string[] = []
): void {
  const { sought, steps } = failure;
  const type = ctx.typeChecker.typeToString(sought.type);
  if (failure.why === "ambiguous") {
    const all = [...stepNotes(ctx, steps), ...notes];
    reportAmbiguous(ctx, at, sought.typeclass, type, failure.candidates, all);
    return;
  }
  const text = failureText(ctx, failure);
  const { typeclass } = sought;
  const remedy =
    failure.why === "missing" && !text.help
      ? missingInstancesFix(ctx, typeclass, [sought.type], derive(typeclass))
      : {};
  const builder = ctx
    .diagnostic(TS9001)
    .at(at)
    .withArgs({
      typeclass: asked.typeclass.name,
      type: ctx.typeChecker.typeToString(asked.type),
    });
  for (const note of [...text.notes, ...notes]) builder.note(note);
  builder
    .help(text.help ?? remedy.help ?? deriveHelp(ctx, sought))
    .fix(remedy.fix)
    .emit();
}

/** What to add for a type that has no instance: a `@derive`, or an instance written by hand. */
function deriveHelp(ctx: MacroContext, sought: InstanceType): string {
  const { typeclass, type } = sought;
  const text = ctx.typeChecker.typeToString(type);
  const declaration = ownedDeclaration(ctx, type);
  if (declaration?.name) {
    return `Add /** @derive(${typeclass.name}) */ to ${text} (${lineOf(declaration.name)})`;
  }
  const what = soughtText(ctx, sought);
  const name = freeInstanceName(ctx, typeclass.name, text);
  return `Declare one: /** @impl */ const ${name}: ${what} = …`;
}
