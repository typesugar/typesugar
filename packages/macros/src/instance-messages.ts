/**
 * What the messages about an instance say (PEP-073): why there is none
 * (TS9001), that two fit equally well (TS9052), that one came with an import
 * made for something else (TS9053), and which values only lack a tag.
 */

import * as ts from "typescript";
import type { DiagnosticFix, FixEdit, MacroContext, ResolutionAttempt } from "@typesugar/core";
import {
  formatResolutionTrace,
  generateHelpFromTrace,
  getSuggestionsForTypeclass,
  importEdit,
  packageNameOfSourceFile,
  packageVersionOfSourceFile,
  TS9001,
  TS9052,
  TS9053,
  topLevelNames,
} from "@typesugar/core";
import {
  adviceFor,
  declarationOf,
  isOfProject,
  isSameTarget,
  type Advice,
  type Target,
  type Use,
} from "./advice.js";
import { freeInstanceName, notOwnedTypeHelp, primitiveInstanceHelp } from "./derived-in-place.js";
import type { InstanceType } from "./generic-instance.js";
import {
  addTagFix,
  missingInstancesFix,
  ownedDeclaration,
  type TryDerive,
} from "./instance-fixes.js";
import {
  isTakenApart,
  broughtIn,
  eitherOf,
  fitsBetter,
  foundText,
  instancesForWhole,
  isDefaultExport,
  isFound,
  lookUp,
  nameOf,
  newSearch,
  placed,
  untaggedInstances,
  type BroughtIn,
  type Failure,
  type Without,
  type Fitting,
  type Found,
  type PlacedInstance,
  type Step,
} from "./instance-lookup.js";
import {
  doInstanceWithoutTags,
  findNearInstances,
  nearInstanceAdvice,
} from "./instance-resolver.js";
import type { ScannedInstance } from "./instance-scanner.js";
import type { DerivationResult } from "./auto-derive.js";
import type { FieldFailure } from "./field-instances.js";
import { typeclassArguments } from "./type-arguments.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

/** `Eq<Set<Money>>`. */
export function soughtText(ctx: MacroContext, sought: InstanceType): string {
  return `${sought.typeclass.name}<${typesText(ctx, sought)}>`;
}

/** All that the typeclass is applied to: `Metres, string`. */
export function typesText(
  { typeChecker }: MacroContext,
  { type, others }: Pick<InstanceType, "type" | "others">
): string {
  return [type, ...(others?.types ?? [])]
    .map((t) => (t ? typeChecker.typeToString(t) : "unknown"))
    .join(", ");
}

// ============================================================================
// Words for an instance
// ============================================================================

/** Where a declaration is: `main.ts:3`. */
export function lineOf(origin: ts.Node): string {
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
export function stepNotes(ctx: MacroContext, steps: readonly Step[]): string[] {
  return steps.map(({ sought, by, needs }) => {
    const how = by ? `uses ${nameOf(by)}, which needs` : "needs";
    return `${soughtText(ctx, sought)} ${how} ${soughtText(ctx, needs)}`;
  });
}

// ============================================================================
// TS9052
// ============================================================================

const COUNTS = ["No", "One", "Two", "Three", "Four"];

/** TS9052: several instances fit `type` equally well, and are equally near. */
export function reportAmbiguous(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: string,
  candidates: readonly PlacedInstance[],
  {
    notes,
    covers,
  }: {
    readonly notes: readonly string[];
    /** None of them is for exactly what was asked for. */
    readonly covers: boolean;
  }
): void {
  const all = candidates.length === 2 ? "both" : "all";
  const names = listed(candidates.map((c) => `${nameOf(c)} (${placeOf(c)})`));
  const types = candidates.map((c) => ownTypes(ctx, typeclass, c));
  const areFor = types.some((t) => t.length > 1)
    ? `for ${listed([...new Set(types.map((t) => `${typeclass.name}<${t.join(", ")}>`))])}`
    : `${all} for ${listed([...new Set(types.flat())])}`;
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
          isGeneric
            ? declare
            : "Remove the @impl tag from all but the one to use" +
              (covers
                ? `, or declare one for ${typeclass.name}<${type}>, such as ` +
                  declarationOf(ctx, typeclass, type, value)
                : ""),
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
  builder.note(`${names} are ${areFor}, and ${all} ${came}`).help(help).emit();
}

/** `eqMaybe ("./maybe.js") is for X | undefined`. */
export function isForText(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  instance: PlacedInstance
): string {
  const types = ownTypes(ctx, typeclass, instance).join(", ");
  return `${nameOf(instance)} (${placeOf(instance)}) is for ${types}`;
}

/** What an instance says that it is for: each type, where the typeclass is applied to several. */
function ownTypes(
  { typeChecker: checker }: MacroContext,
  typeclass: TypeclassRef,
  { resolved }: PlacedInstance
): readonly string[] {
  const { origin, generic, namesOnly, tagArguments, declaredFor, forType } = resolved;
  if (namesOnly) return namesOnly;
  const isValue = !generic && !!origin && ts.isVariableDeclaration(origin);
  const written = isValue
    ? typeclassArguments(checker, checker.getTypeAtLocation(origin), typeclass)
    : [];
  const all = written.length > 1 ? written : (tagArguments ?? []);
  if (all.length < 2) return [checker.typeToString(declaredFor ?? forType)];
  return all.map((t) => (t ? checker.typeToString(t) : "unknown"));
}

// ============================================================================
// TS9053
// ============================================================================

/** How to keep `target`, which came with an import made for something else. */
export function keepBroughtIn(ctx: MacroContext, use: Use, target: Target): Advice | undefined {
  const { instance } = target;
  const advice = adviceFor(ctx, use, target, { to: "To keep it" }, ["import", "declare"]);
  const { exportName, importSpecifier } = instance.resolved;
  if (advice?.way !== "import" || !importSpecifier) return advice;
  const isDefault = isDefaultExport(instance.resolved);
  const name = isDefault ? nameOf(instance) : exportName.split(".")[0];
  return { ...advice, fix: importByName(ctx, name, importSpecifier, isDefault) };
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
 * TS9053, for `summon` and `implicit()`: once for each instance that `found` is made of. `left`
 * is what the lookup left out. Gives the instances that the warnings name as the others.
 */
export function reportBroughtInParts(
  ctx: MacroContext,
  at: ts.Node,
  found: Found,
  left?: Without
): readonly PlacedInstance["identity"][] {
  const reported = new Set<PlacedInstance["identity"]>();
  const others: PlacedInstance["identity"][] = [];
  const searchWithout = (without: Without) => newSearch({ without: eitherOf(left, without), at });
  for (const part of broughtIn(ctx, found, searchWithout)) {
    const { sought, instance } = part.found;
    const again = (target?: Target): boolean => {
      const then = lookUp(ctx, sought, newSearch({ without: left, at }));
      if (!target || !isFound(then) || !isSameTarget(then, target)) return false;
      return !broughtIn(ctx, then, searchWithout).some((p) => p.found === then);
    };
    if (!reported.has(instance.identity)) reportBroughtInPart(ctx, at, part, again);
    reported.add(instance.identity);
    if (!isTakenApart(part.instead)) others.push(part.instead.instance.identity);
  }
  return others;
}

export function reportBroughtInPart(
  ctx: MacroContext,
  at: ts.Node,
  { found, instead, parent }: BroughtIn,
  gets: Use["gets"],
  notes: readonly string[] = []
): void {
  const { instance, sought } = found;
  const what = soughtText(ctx, sought);
  const isApart = isTakenApart(instead);
  const other = isApart ? "one that the derive writes" : foundText(instead);
  const isBetter = isApart || isBetterMatch(found, instead);
  const { typeclass, type, others } = sought;
  const use: Use = { typeclass, types: [type, ...(others?.types ?? [])], others, gets };
  const keep = keepBroughtIn(ctx, use, found);
  const words = { to: `To use ${other}`, now: instance };
  const back = isApart ? undefined : adviceFor(ctx, use, instead, words);
  const builder = ctx
    .diagnostic(TS9053)
    .at(at)
    .withArgs({
      fields: parent ? `The ${what} that ${nameOf(parent.instance)} needs` : `This ${what}`,
      uses: "is",
      instance: nameOf(instance),
      module: placeOf(instance),
      instead: other,
    });
  for (const note of notes) builder.note(note);
  builder
    .note(
      isBetter
        ? betterMatchNote(ctx, found)
        : `It is as good a match as ${isApart ? other : nameOf(instead.instance)}, and nearer`
    )
    .help(...[keep, back].flatMap((advice) => advice?.help ?? []))
    .fix(keep?.fix)
    .emit();
}

/** Why `found` won, where the match decided. */
export function betterMatchNote({ typeChecker }: MacroContext, found: Fitting): string {
  const { instance, fit, otherFits } = found;
  const { generic, forType } = instance.resolved;
  if (otherFits) {
    return `${nameOf(instance)} fits all the types at least as well, and one better. The best match wins, however it was imported`;
  }
  return (
    `${nameOf(instance)} is for ${fit === 3 && !generic ? "exactly " : ""}` +
    `${typeChecker.typeToString(forType)}. The best match wins, however it was imported`
  );
}

/** Did the match decide between them, and not the distance? */
export function isBetterMatch(found: Found, instead: Found): boolean {
  const { instance: a } = found;
  const { instance: b } = instead;
  return (
    fitsBetter(found, instead) || (a.place >= b.place && a.place !== 4) || !!b.resolved.generic
  );
}

// ============================================================================
// TS9001
// ============================================================================

/** What a message says of a lookup that failed. */
export interface FailureText {
  readonly notes: readonly string[];
  /** What to do about it, if this says it all. */
  readonly help?: string;
  /** What else would do. */
  readonly orElse?: string;
  readonly fix?: DiagnosticFix;
}

/** Why there is no instance, for TS9001: the way to what failed, and that. */
export function failureText(
  ctx: MacroContext,
  failure: Failure,
  /** The instance is for a field: what lacks only a tag is said once, for all fields. */
  isField = false
): FailureText {
  const { sought, steps } = failure;
  const what = soughtText(ctx, sought);
  const notes = stepNotes(ctx, steps);
  switch (failure.why) {
    case "missing":
      if (failure.later) return laterText(failure.later, notes);
      if (failure.outOfReach) {
        const name = nameOf(failure.outOfReach);
        const type = name.split(".")[0];
        return {
          notes: [
            ...notes,
            `${name} (${placeOf(failure.outOfReach)}) is ${what}, and ${type} doesn't mean that type here`,
          ],
          help: `Move ${type} to the top level of the file, or use ${name} where ${type} is declared`,
        };
      }
      if (steps.length > 0 || isField) notes.push(`${what} — no instance in scope`);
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
    case "early":
      return laterText(failure.by, notes);
    case "ambiguous":
      break;
  }
  const [whole] = instancesForWhole(ctx, sought);
  notes.push(...forWholeNotes(ctx, sought));
  if (isField) return { notes };
  const untagged = untaggedOnTheWay(ctx, failure);
  const type = whole && ctx.typeChecker.typeToString(whole.resolved.forType);
  const orElse = type && steps.length === 0 ? `give the value the type ${type}` : undefined;
  return { ...untagged, orElse, notes: [...notes, ...untagged.notes] };
}

/**
 * An instance for a union isn't one for the types in it: `either ("./lib.js") is for
 * string | number, not for string alone`.
 */
export function forWholeNotes(ctx: MacroContext, sought: InstanceType): string[] {
  const { typeChecker: checker } = ctx;
  const part = checker.typeToString(sought.type);
  return instancesForWhole(ctx, sought).map((whole) => {
    const all = checker.typeToString(whole.resolved.forType);
    return `${nameOf(whole)} (${placeOf(whole)}) is for ${all}, not for ${part} alone`;
  });
}

/** `instance` may not have its value yet where it is used. */
function laterText(instance: PlacedInstance, notes: readonly string[]): FailureText {
  const { origin } = instance.resolved;
  const name = nameOf(instance);
  return {
    notes: [...notes, `${name} is made ${origin ? `at ${lineOf(origin)}` : "later"}, below this`],
    help: `Move the declaration of ${name.split(".")[0]} above this use`,
  };
}

/** {@link untaggedText} for what was asked, or else for the first of its needs that has any. */
function untaggedOnTheWay(ctx: MacroContext, { sought, steps }: Failure): FailureText {
  for (const step of steps) {
    const text = untaggedText(ctx, step.sought);
    if (text.notes.length > 0) return text;
  }
  return untaggedText(ctx, sought);
}

/** The values that would be the instance if they had a tag. */
export function untaggedText(ctx: MacroContext, sought: InstanceType | undefined): FailureText {
  if (!sought) return { notes: [] };
  const type = typesText(ctx, sought);
  const declare = (i: PlacedInstance): string =>
    `Declare it here: ${declarationOf(ctx, sought.typeclass, type, nameOf(i))}`;
  return lacksTagText(ctx, untaggedInstances(ctx, sought), soughtText(ctx, sought), declare);
}

/**
 * {@link untaggedText} for the `FlatMap` or the `ParCombine` of `brand` that a comprehension needs.
 * Another constant would lack its `@do-methods`, so there is nothing to declare.
 */
export function untaggedDoText(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  brand: string,
  valueType?: ts.Type
): FailureText {
  const instance = doInstanceWithoutTags(ctx, typeclass, brand, valueType);
  const all = instance
    ? [placed(ctx, typeclass, { detectedVia: "type-annotation", ...instance })]
    : [];
  return lacksTagText(ctx, all, `${typeclass.name}<${brand}>`, () => undefined);
}

function lacksTagText(
  ctx: MacroContext,
  all: readonly PlacedInstance[],
  what: string,
  declare: (instance: PlacedInstance) => string | undefined
): FailureText {
  if (all.length === 0) return { notes: [] };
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
  const isTagMissing = !outdated && more.length === 0 && !!origin && isOfProject(ctx, origin);
  const help = outdated
    ? `Update ${outdated.name} to its latest version`
    : more.length > 0
      ? "Tag the one to use: write /** @impl */ above it"
      : isTagMissing
        ? "Add /** @impl */ above it"
        : only.resolved.generic
          ? undefined
          : declare(only);
  return { notes, help, fix: isTagMissing ? addTagFix(only) : undefined };
}

/** What to say of a derivation that lacks instances for `types`: first those that lack only a tag. */
function fieldsRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  derive: (typeclass: TypeclassRef) => TryDerive | undefined,
  failures: readonly FieldFailure[] = []
): FailureText {
  // A generic instance can need one of another typeclass.
  const other = failures.find(({ failure: f }) => !sameTypeclassRef(f.sought.typeclass, typeclass));
  if (other) {
    const { sought } = other.failure;
    return fieldsRemedy(ctx, sought.typeclass, [sought.type], derive);
  }
  const ends = fieldFailuresText(
    ctx,
    failures.filter(({ failure: f }) => f.why !== "missing" || f.outOfReach)
  );
  if (ends.help) return { notes: [], help: ends.help };
  const texts = types.map((type) => {
    const way = failures.find(({ failure }) => failure.sought.type === type)?.failure;
    if (way) return untaggedOnTheWay(ctx, way);
    return type && untaggedText(ctx, { typeclass, type });
  });
  const notes = [...new Set(texts.flatMap((t) => t?.notes ?? []))];
  const helps = [...new Set(texts.flatMap((t) => t?.help ?? []))];
  const rest = types.filter((_, i) => !texts[i]?.help);
  const tryDerive = derive(typeclass);
  const { help = declareHelp(ctx, typeclass, rest, tryDerive), fix } = missingInstancesFix(
    ctx,
    typeclass,
    rest,
    tryDerive
  );
  if (helps.length === 0) return { notes, help, fix };
  return {
    notes,
    help: [...helps, ...(help ? [help] : [])].join("\n    "),
    fix: allOf(texts.flatMap((t) => t?.fix ?? [])),
  };
}

/** {@link fieldsRemedy} for what `derivation` says that it lacks. */
export function derivationRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { failedFieldTypes = [], failures }: DerivationResult,
  derive: (typeclass: TypeclassRef) => TryDerive | undefined
): FailureText {
  if (failedFieldTypes.length === 0) return { notes: [] };
  return fieldsRemedy(ctx, typeclass, failedFieldTypes, derive, failures);
}

/** `fixes` of one kind as one. */
export function allOf(fixes: readonly DiagnosticFix[]): DiagnosticFix | undefined {
  const [first, ...others] = new Map(fixes.map((f) => [JSON.stringify(f), f])).values();
  if (!first || others.length === 0) return first;
  return {
    ...first,
    description: [first, ...others].map((f) => f.description).join(", and "),
    edits: [first, ...others].flatMap((f) => f.edits),
  };
}

/** What a derivation says of the fields that have no instance: for each, the way to what is missing. */
export function fieldFailuresText(
  ctx: MacroContext,
  failures: readonly FieldFailure[]
): FailureText {
  const texts = failures.map(({ field, failure }) => {
    const { notes, help } = failureText(ctx, failure, true);
    const [first, ...rest] = notes;
    return { notes: [`field \`${field}\`: ${first}`, ...rest.map((n) => `  ${n}`)], help };
  });
  const helps = [...new Set(texts.flatMap((t) => t.help ?? []))];
  return { notes: texts.flatMap((t) => t.notes), help: helps.join("\n    ") || undefined };
}

/**
 * Why a derivation failed: for each field without an instance, the way to what
 * is missing, or else the whole trace.
 */
export function derivationNotes(
  ctx: MacroContext,
  { failures = [], failedFieldTypes = [], trace }: DerivationResult,
  sought: string,
  attempts: ResolutionAttempt[] = trace
): string[] {
  if (failures.length === 0 || failures.length < failedFieldTypes.length) {
    return formatResolutionTrace({ sought, attempts, finalResult: "failed" });
  }
  // Those that were found for a type that is only close to a field's.
  const near = trace.filter((a) => a.step === "explicit-instance").flatMap((a) => a.reason ?? []);
  return [...fieldFailuresText(ctx, failures).notes, ...near];
}

/** What to add for each of `types`. */
function declareHelp(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  tryDerive: TryDerive | undefined
): string | undefined {
  const lines = types.flatMap((type) =>
    type && !(type.flags & ts.TypeFlags.TypeParameter)
      ? deriveHelp(ctx, { typeclass, type }, tryDerive)
      : []
  );
  return lines.length > 0 ? [...new Set(lines)].join("\n    ") : undefined;
}

const article = (word: string): string => (/^[AEIOU]/.test(word) ? "an" : "a");

/** The package of typesugar's own that declares the instance, if it is from before its instances had tags. */
export function oldPackageOf(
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

/**
 * The error for a lookup that `asked` for an instance at `at`: TS9052, or
 * TS9001 with the way to what is missing. `notes` come last. `derive` is what
 * the fix asks the derivation of a typeclass.
 */
export function reportFailure(
  ctx: MacroContext,
  at: ts.Node,
  asked: InstanceType & { readonly rest?: readonly (ts.Type | undefined)[] },
  failure: Failure,
  derive: (typeclass: TypeclassRef) => TryDerive | undefined,
  notes: readonly string[] = []
): void {
  const { sought, steps } = failure;
  if (failure.why === "ambiguous") {
    const all = [...stepNotes(ctx, steps), ...notes];
    reportAmbiguous(ctx, at, sought.typeclass, typesText(ctx, sought), failure.candidates, {
      notes: all,
      covers: failure.covers,
    });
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
      type: [asked.type, ...(asked.rest ?? [])]
        .map((t) => (t ? ctx.typeChecker.typeToString(t) : "unknown"))
        .join(", "),
    });
  for (const note of [...text.notes, ...notes]) builder.note(note);
  const help = text.help ?? remedy.help ?? deriveHelp(ctx, sought, derive(typeclass));
  builder
    .help(text.orElse ? `${help}, or ${text.orElse}` : help)
    .fix(text.fix ?? remedy.fix)
    .emit();
}

/** A use that nothing was found for, and that can't be derived in its place either. */
export interface NoInstance {
  readonly typeclass: TypeclassRef;
  /** Undefined for a type parameter, and for a type that a macro wrote, which has no type here. */
  readonly type: ts.Type | undefined;
  /** The type as the messages write it, and all that the typeclass is applied to. */
  readonly typeName: string;
  readonly allTypes: string;
  /** What the lookup asked for: the values that would be that, if they had a tag, come first. */
  readonly sought: InstanceType | undefined;
  readonly derivation: DerivationResult;
  readonly attempts: ResolutionAttempt[];
  readonly derive: (typeclass: TypeclassRef) => TryDerive | undefined;
  /** What the instance is for: `implicit parameter: S`. */
  readonly forParameter?: string;
  /** The instances that would need a type annotation to be compared. */
  readonly unread?: readonly ScannedInstance[];
  /** What to do about an instance for a type that is only close. */
  readonly nearAdvice?: string;
  /** Said in place of how to get an instance. */
  readonly instead?: { readonly notes: readonly string[]; readonly help: string };
}

/** TS9001 for {@link NoInstance}, where {@link reportFailure} is for a lookup that found something. */
export function reportNoInstance(ctx: MacroContext, at: ts.Node, none: NoInstance): void {
  const { typeclass, type, typeName, allTypes, derivation, attempts, forParameter } = none;
  const { name } = typeclass;
  const what = `${name}<${allTypes}>`;
  const lacksTag = untaggedText(ctx, none.sought);
  const remedy = derivationRemedy(ctx, typeclass, derivation, none.derive);
  const instead = lacksTag.help ? undefined : none.instead;
  const notes = [
    ...derivationNotes(ctx, derivation, what, attempts),
    ...(forParameter ? [forParameter] : []),
    ...(type ? forWholeNotes(ctx, { typeclass, type }) : []),
    ...lacksTag.notes,
    ...remedy.notes,
    ...(none.unread ?? []).map(({ exportName, forTypeString }) => {
      const own = `${name}<${forTypeString}>`;
      return (
        `'${exportName}' may be for this type, but its tag, @impl ${own}, can't be compared ` +
        `with it. Annotate it: const ${exportName}: ${own}`
      );
    }),
    ...(type ? findNearInstances(ctx, typeclass, type, at, true) : []).map(
      (why) => `${why}. ${none.nearAdvice ?? nearInstanceAdvice(ctx, name, type!)}`
    ),
    ...(instead?.notes ?? []),
  ];
  const builder = ctx.diagnostic(TS9001).at(at).withArgs({ typeclass: name, type: allTypes });
  for (const note of notes) builder.note(note);
  const help = (): string => {
    const text =
      remedy.help ??
      generateHelpFromTrace({ sought: what, attempts, finalResult: "failed" }, name, typeName);
    const notOwned = notOwnedTypeHelp(ctx, type, name, typeName);
    const own =
      primitiveInstanceHelp(type, name, typeName, ctx.program) ??
      (notOwned ? `${text}\n    ${notOwned}` : text);
    // Only when the typeclass itself isn't in scope: the import of an `Eq` that the file has
    // doesn't bring the instance, which is what is missing.
    const [add] = typeclass.symbol ? [] : getSuggestionsForTypeclass(name);
    return add ? `${own}\n    Add: ${add.importStatement}` : own;
  };
  builder
    .help(lacksTag.help ?? instead?.help ?? help())
    .fix(lacksTag.fix ?? remedy.fix)
    .emit();
}

/** What to add for a type that has no instance: a `@derive`, or an instance written by hand. */
function deriveHelp(
  ctx: MacroContext,
  sought: InstanceType,
  tryDerive: TryDerive | undefined
): string {
  const { typeclass, type } = sought;
  const text = ctx.typeChecker.typeToString(type);
  const declaration = ownedDeclaration(ctx, type);
  // An empty list: nothing is missing, and it still can't be derived.
  if (declaration?.name && tryDerive && tryDerive(type, declaration)?.length !== 0) {
    return `Add \`/** @derive(${typeclass.name}) */\` to ${text} (${lineOf(declaration.name)})`;
  }
  const what = soughtText(ctx, sought);
  const name = freeInstanceName(ctx, typeclass.name, text);
  return `Declare one: /** @impl */ const ${name}: ${what} = …`;
}
