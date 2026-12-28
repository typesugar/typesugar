/**
 * What the messages about an instance say (PEP-073): why there is none
 * (TS9001), that two fit equally well (TS9052), that one came with an import
 * made for something else (TS9053), and which values only lack a tag.
 */

import * as ts from "typescript";
import { EXACT, goalOf } from "./type-matching.js";
import type { DiagnosticFix, FixEdit, MacroContext, ResolutionAttempt } from "@typesugar/core";
import {
  forEachDescendant,
  formatResolutionTrace,
  generateHelpFromTrace,
  getSuggestionsForTypeclass,
  importEdit,
  packageNameOfSourceFile,
  packageVersionOfSourceFile,
  TS9001,
  TS9052,
  TS9053,
  TS9805,
  topLevelNames,
} from "@typesugar/core";
import {
  adviceFor,
  alone,
  isOfProject,
  isSameTarget,
  lineFor,
  textInFile,
  type Advice,
  type Target,
  type Use,
} from "./advice.js";
import {
  freeInstanceName,
  notOwnedTypeHelp,
  primitiveInstanceHelp,
  undecided,
} from "./derived-in-place.js";
import { type Asked, type InstanceType, soughtText, typesText } from "./generic-instance.js";
import {
  addDeriveFix,
  addTagFix,
  importInstancesFix,
  missingInstancesFix,
  ownedDeclaration,
  type TryDerive,
} from "./instance-fixes.js";
import {
  isTakenApart,
  broughtIn,
  eitherOf,
  extendingInstances,
  findInstance,
  fitsBetter,
  fittingInstances,
  foundText,
  instancesForWhole,
  isFound,
  lookUp,
  nameOf,
  newSearch,
  placedAs,
  untaggedInstances,
  type BroughtIn,
  type Ambiguity,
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
import {
  isAutomatic,
  isTypeConstructor,
  misplacedImplOf,
  type DoNotationMeta,
  type ScannedInstance,
} from "./instance-scanner.js";
import { instanceOfOtherCopy, type AskedIn } from "./instances-elsewhere.js";
import type { DerivationResult, FailedField } from "./auto-derive.js";
import type { ImportedName } from "./supposed.js";
import { typeclassArguments } from "./type-arguments.js";
import { importedName } from "./names-in-file.js";
import { hasParameter } from "./type-matching.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";
import { isHktTypeclass } from "./typeclass-index.js";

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

/** TS9052: several instances fit what is sought equally well, and are equally near. */
export function reportAmbiguous(
  ctx: MacroContext,
  at: ts.Node,
  { sought, candidates, covers }: Ambiguity,
  notes: readonly string[]
): void {
  const { typeclass } = sought;
  const type = typesText(ctx, sought);
  const all = candidates.length === 2 ? "both" : "all";
  const names = listed(candidates.map((c) => `${nameOf(c)} (${placeOf(c)})`));
  const types = candidates.map((c) => ownTypes(ctx, typeclass, c));
  const areFor = types.some((t) => t.length > 1)
    ? `for ${listed([...new Set(types.map((t) => `${typeclass.name}<${t.join(", ")}>`))])}`
    : `${all} for ${listed([...new Set(types.flat())])}`;
  const { place } = candidates[0];
  const isGeneric = candidates.some((c) => c.resolved.generic);
  const declared = declarationHere(ctx, sought, candidates[0]);
  const such = declared ? `, such as ${declared}` : "";
  const declare = `Declare the one to use in this file${such}`;
  const forWhole = covers ? `, or declare one for ${typeclass.name}<${type}>${such}` : "";
  const untag = `Remove the @impl tag from all but the one to use${forWhole}`;
  const importIt = "Import the one to use by name";
  const cameAndHelp = {
    1: ["are in this file", isGeneric ? declare : untag],
    2: ["are imported by name", declare],
    3: ["came with an import of something else", importIt],
    4: [`come from ${placeOf(candidates[0])}`, importIt],
  } as const;
  const [came, help] = cameAndHelp[place];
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

/** The line that has `instance` used for `sought` in the file, with what to import first. */
function declarationHere(
  ctx: MacroContext,
  { typeclass, type, others }: InstanceType,
  instance: PlacedInstance
): string | undefined {
  const types = [type, ...(others?.types ?? [])];
  const line = lineFor(ctx, { typeclass, types }, alone(instance));
  if (!line) return undefined;
  return line.first.length > 0 ? `${line.text} (first ${line.first.join(" and ")})` : line.text;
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
  const advice = adviceFor(ctx, use, target, { to: "To keep it" }, ["import", "declare"]);
  const from = importedName(target.instance);
  if (advice?.way !== "import" || !from) return advice;
  return { ...advice, fix: importByName(ctx, from) };
}

function importByName(
  ctx: MacroContext,
  { name, module, isDefault }: ImportedName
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
    `${nameOf(instance)} is for ${fit === EXACT && !generic ? "exactly " : ""}` +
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
function failureText(
  ctx: MacroContext,
  failure: Failure,
  {
    isField = false,
    at,
    askedIn,
  }: {
    /** The instance is for a field: which others would do is said once, for all fields. */
    readonly isField?: boolean;
    /** What needs it. */
    readonly at?: ts.Node;
    readonly askedIn?: AskedIn;
  } = {}
): FailureText {
  const { sought, steps } = failure;
  const what = soughtText(ctx, sought);
  const notes = stepNotes(ctx, steps);
  switch (failure.why) {
    case "missing":
      if (failure.later) return laterText(failure.later, notes);
      if (failure.outOfReach) return outOfReachText(failure.outOfReach, what, notes);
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
  const wholes = instancesForWhole(ctx, sought);
  const [whole] = wholes;
  notes.push(...wholes.map((one) => forWholeNote(ctx, one, sought.type)));
  if (isField) return { notes };
  const untagged = untaggedOnTheWay(ctx, failure);
  // `askedIn` says what is asked for at `at`, not what an instance for that needs.
  const askedElsewhere = steps.length === 0 ? askedIn : undefined;
  const unused =
    failure.why === "missing" ? withRemedy(ctx, untagged, sought, at, askedElsewhere) : untagged;
  const type = whole && ctx.typeChecker.typeToString(whole.resolved.forType);
  const orElse = type && steps.length === 0 ? `give the value the type ${type}` : undefined;
  return { ...unused, orElse, notes: [...notes, ...unused.notes] };
}

/**
 * An instance for a union isn't one for the types in it: `either ("./lib.js") is for
 * string | number, not for string alone`.
 */
function forWholeNote(ctx: MacroContext, whole: PlacedInstance, type: ts.Type): string {
  const { typeChecker: checker } = ctx;
  const [all, part] = [whole.resolved.forType, type].map((t) => checker.typeToString(t));
  return `${nameOf(whole)} (${placeOf(whole)}) is for ${all}, not for ${part} alone`;
}

/** The companion `instance` is there, and has no name where it is used. */
function outOfReachText(
  instance: PlacedInstance,
  what: string,
  notes: readonly string[]
): FailureText {
  const { origin, source } = instance.resolved;
  const name = nameOf(instance);
  const type = name.slice(0, name.lastIndexOf("."));
  const isHere = source === "local-scope";
  const why = isHere ? `${type} doesn't mean that type here` : `this file can't import ${type}`;
  const [hidden, namespace] = notExported(origin as ts.DeclarationStatement);
  const move = `Move ${type} to the top level of the file, or use ${name} where ${type} is declared`;
  const from = namespace ? `the namespace ${namespace}` : "its module, and not as a type only";
  return {
    notes: [...notes, `${name} (${placeOf(instance)}) is ${what}, and ${why}`],
    help: isHere && !namespace ? move : `Export ${hidden} from ${from}`,
  };
}

/**
 * Which name keeps others from reaching `declared`: its own, or that of a namespace around it, with
 * the namespace that doesn't export it. Without one, the module doesn't.
 */
function notExported(declared: ts.DeclarationStatement): [name: string, namespace?: string] {
  const { parent } = declared;
  const name = declared.name?.text ?? "";
  // `namespace Shop.Back { … }` exports `Back`.
  if (ts.isModuleDeclaration(parent)) return notExported(parent);
  if (!ts.isModuleBlock(parent)) return [name];
  const isExported = (ts.getCombinedModifierFlags(declared) & ts.ModifierFlags.Export) !== 0;
  const isAmbient = declared.getSourceFile().isDeclarationFile;
  return isExported || isAmbient ? notExported(parent.parent) : [name, parent.parent.name.text];
}

/** `instance` may not have its value yet where it is used. */
function laterText(instance: PlacedInstance, notes: readonly string[]): FailureText {
  const { origin } = instance.resolved;
  const name = nameOf(instance);
  return {
    notes: [...notes, `${name} is made ${origin ? `at ${lineOf(origin)}` : "later"}, below this`],
    help: moveUp(instance),
  };
}

const moveUp = (instance: PlacedInstance): string =>
  `Move the declaration of ${nameOf(instance).split(".")[0]} above this use`;

/** {@link untaggedText} for what was asked, or else for the first of its needs that has any. */
function untaggedOnTheWay(ctx: MacroContext, { sought, steps }: Failure): FailureText {
  for (const step of steps) {
    const text = untaggedText(ctx, step.sought);
    if (text.notes.length > 0) return text;
  }
  return untaggedText(ctx, sought);
}

/** `text`, or if that has nothing to do about it, what else gives `sought`. */
function withRemedy(
  ctx: MacroContext,
  text: FailureText,
  sought: InstanceType,
  at: ts.Node | undefined,
  askedIn: AskedIn | undefined
): FailureText {
  if (text.help) return text;
  const imported = importInstancesFix(ctx, [sought], askedIn);
  if (imported.help) return { ...text, ...imported };
  const copy = otherCopyText(ctx, sought);
  if (copy) return copy;
  const caller = at && fromCallerText(ctx, sought, at);
  return caller ? { notes: [...text.notes, ...caller.notes], help: caller.help } : text;
}

/** The instance that is there, for a second installed copy of the typeclass. */
function otherCopyText(ctx: MacroContext, sought: InstanceType): FailureText | undefined {
  const other = instanceOfOtherCopy(ctx, sought);
  if (!other) return undefined;
  const { instance, packageName, has, needs } = other;
  const ofWhich = has === needs ? `another copy of ${packageName} ${has}` : `${packageName} ${has}`;
  const { name } = sought.typeclass;
  return {
    notes: [
      `${nameOf(instance)} (${placeOf(instance)}) is for the ${name} of ${ofWhich}` +
        (has === needs ? "" : `, and the ${name} asked for is that of ${needs}`),
    ],
    help: `Install one copy of ${packageName}, so that both have the same ${name}`,
  };
}

/** The type that an instance is for, as it is written: `Array` in `Functor<Array>`, whose type is `T[]` to TypeScript. */
function forText(
  { typeChecker, program }: MacroContext,
  { typeclass, type }: Pick<InstanceType, "typeclass" | "type">
): string {
  const isBare = isHktTypeclass(program, typeclass) && isTypeConstructor(typeChecker, type);
  const symbol = isBare ? (type.aliasSymbol ?? type.symbol) : undefined;
  return symbol?.name ?? typeChecker.typeToString(type);
}

/** `GraphLike<Links, …, …>`: what to write, with `open(i)` for the types that the call doesn't say. */
function appliedText(
  ctx: MacroContext,
  sought: InstanceType,
  open: (index: number) => string = () => "…"
): string {
  const isKnown = (t: ts.Type | undefined): t is ts.Type =>
    !!t && !(t.flags & ts.TypeFlags.Unknown);
  const later = (sought.others?.types ?? []).map((t, i) =>
    isKnown(t) ? ctx.typeChecker.typeToString(t) : open(i + 1)
  );
  return `${sought.typeclass.name}<${[forText(ctx, sought), ...later].join(", ")}>`;
}

/** The function around `at` whose caller chooses a type parameter that `isSought`. For a field or a getter, the class. */
function callerOf(
  at: ts.Node,
  isSought: (param: ts.TypeParameterDeclaration) => boolean
):
  | { readonly around: ts.SignatureDeclaration | ts.ClassLikeDeclaration; readonly free: string }
  | undefined {
  let around: ts.SignatureDeclaration | ts.ClassLikeDeclaration | undefined;
  for (let node = at; node && !ts.isSourceFile(node); node = node.parent) {
    // A getter has no parameters, and a setter's one is the value.
    if (ts.isAccessor(node) || (!ts.isFunctionLike(node) && !ts.isClassLike(node))) continue;
    // A method, for a type parameter of its class.
    if (ts.isFunctionLike(node) || !around) around = node;
    const free = node.typeParameters?.find(isSought);
    if (free) return { around, free: free.name.text };
  }
  return undefined;
}

/** For a type that the caller of the function around `at` chooses: that function needs a parameter. */
function fromCallerText(
  ctx: MacroContext,
  sought: InstanceType,
  at: ts.Node
): FailureText | undefined {
  const { typeChecker: checker } = ctx;
  const { typeclass, type, others } = sought;
  const types = [type, ...(others?.types ?? [])];
  const written = ts.getOriginalNode(at);
  const caller = callerOf(written, (p) => {
    const param = checker.getTypeAtLocation(p);
    return types.some((t) => t && hasParameter(checker, t, param));
  });
  if (!caller) return undefined;
  const notes = [
    `\`${caller.free}\` can be any type here, so only the caller can have the instance`,
  ];
  const { parent: holder } = written;
  const isDefault =
    ts.isParameter(holder) &&
    holder.initializer === written &&
    checker.getTypeAtLocation(holder).symbol === typeclass.symbol;
  return {
    notes,
    help: isDefault
      ? "Write `= implicit()` in place of this default"
      : addedParameterText(ctx, sought, caller.around),
  };
}

/** The parameter for `sought` that `around` can have, under names that aren't used in it. */
function addedParameterText(
  ctx: MacroContext,
  sought: InstanceType,
  around: ts.SignatureDeclaration | ts.ClassLikeDeclaration
): string {
  const { typeclass } = sought;
  const used = new Set<string>();
  forEachDescendant(around, (node) => {
    if (ts.isIdentifier(node)) used.add(node.text);
  });
  const unused = (name: string): string => {
    let free = name;
    for (let i = 2; used.has(free); i++) free = `${name}${i}`;
    used.add(free);
    return free;
  };
  const initials = typeclass.name.replace(/[^A-Z]/g, "") || typeclass.name[0];
  const name = unused(initials);
  const [first] = typeclass.symbol?.declarations ?? [];
  const added: string[] = [];
  const wanted = appliedText(ctx, sought, (i) => {
    const own = first && ts.isInterfaceDeclaration(first) ? first.typeParameters?.[i] : undefined;
    added.push(unused(own?.name.text ?? "T"));
    return added[added.length - 1];
  });
  const isConstructor = ts.isClassLike(around) || ts.isConstructorDeclaration(around);
  const { parent } = around;
  const own = around.name ?? (ts.isVariableDeclaration(parent) ? parent.name : undefined);
  const whom = isConstructor ? "the constructor" : own ? `\`${own.getText()}\`` : "the function";
  const parameter = `${name}: ${wanted} = implicit()`;
  const give = `Give ${whom} a parameter that its callers fill in: \`${parameter}\``;
  if (added.length === 0) return give;
  return `${give}, and the type parameter${added.length > 1 ? "s" : ""} ${listed(added)}`;
}

/** The values that would be the instance if they had a tag. */
export function untaggedText(ctx: MacroContext, sought: InstanceType | undefined): FailureText {
  if (!sought) return { notes: [] };
  const declare = (i: PlacedInstance): string | undefined => {
    const line = declarationHere(ctx, sought, i);
    return line && `Declare it here: ${line}`;
  };
  return lacksTagText(ctx, untaggedInstances(ctx, sought), soughtText(ctx, sought), declare);
}

/**
 * {@link untaggedText} for the `FlatMap` or the `ParCombine` of `brand` that a comprehension needs.
 * Another constant would lack its `@do-methods`, so there is nothing to declare. `serves` says
 * whether the comprehension could use one, by those.
 */
export function untaggedDoText(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  brand: string,
  valueType?: ts.Type,
  serves: (doMeta: DoNotationMeta | undefined) => boolean = () => true
): FailureText {
  const { resolved, doMeta } = doInstanceWithoutTags(ctx, typeclass, brand, valueType) ?? {};
  const lacksTag = resolved && !isAutomatic(resolved) && serves(doMeta);
  const all = lacksTag ? [placedAs(ctx, typeclass, resolved)] : [];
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
  const misplaced = all.map(({ resolved: { origin } }) => origin && misplacedImplOf(origin));
  const notes = all.map((i, at) => {
    const isFunction = !!i.resolved.generic;
    const from = old[at];
    const { origin } = i.resolved;
    const place = origin && isOfProject(ctx, origin) ? lineOf(origin) : placeOf(i);
    const has = misplaced[at]
      ? "its @impl comes after other text on the line, which makes it no tag"
      : "has no @impl tag, so nothing uses it by itself";
    return from
      ? `${nameOf(i)} in ${from.name} ${from.version} has no @impl tag. This version of typesugar needs one`
      : `${nameOf(i)} (${place}) ${isFunction ? "makes" : "is"} ${article(what)} ${what}, but ${has}`;
  });
  const [only, ...more] = all;
  const { origin } = only.resolved;
  const isTagMissing = !!origin && isOfProject(ctx, origin);
  if (outdated) return { notes, help: `Update ${outdated.name} to its latest version` };
  if (more.length > 0) return { notes, help: "Tag the one to use: write /** @impl */ above it" };
  if (isTagMissing) {
    const help = misplaced[0] ? "Put the @impl on a line of its own" : "Add /** @impl */ above it";
    return { notes, help, fix: addTagFix(only) };
  }
  return { notes, help: only.resolved.generic ? undefined : declare(only) };
}

/** What to say of a derivation that lacks instances for `fields`: first those that lack only a tag. */
function fieldsRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  fields: readonly Partial<FailedField>[],
  derive: (typeclass: TypeclassRef) => TryDerive | undefined,
  at: ts.Node
): FailureText {
  const failures = fields.flatMap((f) => f.failure ?? []);
  // A generic instance can need one of another typeclass.
  const other = failures.find((f) => !sameTypeclassRef(f.sought.typeclass, typeclass))?.sought;
  if (other) return fieldsRemedy(ctx, other.typeclass, [{ lacking: other.type }], derive, at);
  const isEnd = (f: Failure): boolean => f.why !== "missing" || !!f.outOfReach;
  const ends = helpsOf(failures.filter(isEnd).map((f) => failureText(ctx, f, { isField: true })));
  if (ends) return { notes: [], help: ends };
  const texts = fields.map(({ lacking: type, failure }) => {
    if (failure) return untaggedOnTheWay(ctx, failure);
    return type && untaggedText(ctx, { typeclass, type });
  });
  const notes = [...new Set(texts.flatMap((t) => t?.notes ?? []))];
  const helps = [...new Set(texts.flatMap((t) => t?.help ?? []))];
  const rest = fields.flatMap((f, i) => (texts[i]?.help ? [] : [f.lacking]));
  const tryDerive = derive(typeclass);
  const missing = tryDerive ? missingInstancesFix(ctx, typeclass, rest, tryDerive) : {};
  // With an import to add, that is what to do.
  const extending = missing.help
    ? []
    : fields.flatMap(({ lacking, failure }, i) => {
        const type = failure?.sought.type ?? lacking;
        return type && !texts[i]?.help ? extendingHelp(ctx, { typeclass, type }, at) : [];
      });
  const help = missing.help ?? declareHelp(ctx, typeclass, rest, tryDerive);
  const lines = [...new Set([...helps, ...extending, ...(help ? [help] : [])])];
  return {
    notes,
    help: lines.join("\n    ") || undefined,
    fix:
      helps.length > 0
        ? allOf(texts.flatMap((t) => t?.fix ?? []))
        : undecided(missing.fix, extending),
  };
}

/** {@link fieldsRemedy} for what `derivation` says that it lacks. */
export function derivationRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { failedFields = [] }: DerivationResult,
  derive: (typeclass: TypeclassRef) => TryDerive | undefined,
  at: ts.Node
): FailureText {
  return failedFields.length > 0
    ? fieldsRemedy(ctx, typeclass, failedFields, derive, at)
    : { notes: [] };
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

/** The help of `texts` as one, each line once. */
function helpsOf(texts: readonly FailureText[]): string | undefined {
  return [...new Set(texts.flatMap((t) => t.help ?? []))].join("\n    ") || undefined;
}

/**
 * Why a derivation failed: for each field without an instance, the way to what
 * is missing, or else the whole trace.
 */
export function derivationNotes(
  ctx: MacroContext,
  { failedFields = [], trace }: DerivationResult,
  sought: string,
  attempts: ResolutionAttempt[] = trace
): string[] {
  if (failedFields.length === 0 || failedFields.some((f) => !f.failure)) {
    return formatResolutionTrace({ sought, attempts, finalResult: "failed" });
  }
  const ways = failedFields.flatMap(({ field, failure }) => {
    const [first, ...rest] = failure ? failureText(ctx, failure, { isField: true }).notes : [];
    return [`field \`${field}\`: ${first}`, ...rest.map((n) => `  ${n}`)];
  });
  // Those that were found for a type that is only close to a field's.
  const near = trace.filter((a) => a.step === "explicit-instance").flatMap((a) => a.reason ?? []);
  return [...ways, ...near];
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
// An instance of a typeclass that extends the one asked for
// ============================================================================
// remove-in 1.0.0: this section and its uses, with TS9805. PEP-073's Wave 5 uses such an instance

/**
 * What to say of the instances that nothing uses here, because their typeclass only extends the one
 * that is sought, "`maxP` is a `Monoid<P>`, which extends `Semigroup<P>`", with the line that has it used.
 */
export function extendingHelp(
  ctx: MacroContext,
  sought: InstanceType,
  at: ts.Node,
  all = extendingInstances(ctx, sought, at)
): readonly string[] {
  const { typeclass, type } = sought;
  const lookAgain = (): Found | Failure => findInstance(ctx, sought, { at });
  if (all.length === 0) return [];
  // The type derives the one that is sought too, too late for this use.
  const now = lookAgain();
  if (!isFound(now) && now.why === "missing" && now.later) return [moveUp(now.later)];
  const gets: Use["gets"] = (target) => {
    const found = lookAgain();
    return !!target && isFound(found) && isSameTarget(found, target);
  };
  return all.map((found) => {
    const what = soughtText(ctx, found.sought);
    const fact =
      `\`${textInFile(ctx, found)}\` is ${article(what)} \`${what}\`, ` +
      `which extends \`${soughtText(ctx, sought)}\``;
    const use: Use = { typeclass, types: [type], gets, at };
    const advice = adviceFor(ctx, use, found, { to: "To use it here" }, ["declare"]);
    return advice ? `${fact}. ${advice.help}` : fact;
  });
}

/** An operator that a typeclass of `candidates` has, on values of `types`. */
export interface OperatorUse {
  /** What is written: `===`. */
  readonly text: string;
  readonly candidates: readonly { readonly typeclass: TypeclassRef }[];
  /** The types to look for, in turn. */
  readonly types: readonly ts.Type[];
  /** What happens without an instance, if it isn't an error: `compares references`. */
  readonly native?: string;
  /** How to say that this is meant. */
  readonly keep?: string;
  /**
   * Can `candidate`'s method take the other operand, with an instance for `type`? If not, one that a
   * message says to declare wouldn't be used.
   */
  readonly fits?: (candidate: number, type: ts.Type) => boolean;
}

/**
 * TS9805 for an operator at `node` that stays JavaScript's, where the only instance is of a
 * typeclass that extends the operator's.
 */
export function reportOnlyExtending(
  ctx: MacroContext,
  at: ts.Node,
  node: ts.Expression,
  { text, candidates, types, native = "stays JavaScript's", keep, fits }: OperatorUse
): void {
  for (const [i, { typeclass }] of candidates.entries()) {
    for (const type of types) {
      const sought: InstanceType = { typeclass, type };
      const passedOver = extendingInstances(ctx, sought, node);
      if (passedOver.length === 0 || (fits && !fits(i, type))) continue;
      // One that an operator doesn't look for: std's `Eq<string>`, for a branded string.
      if (fittingInstances(ctx, typeclass, goalOf(type), { at: node }).length > 0) continue;
      ctx
        .diagnostic(TS9805)
        .at(at)
        .withArgs({
          operator: text,
          native,
          typeclass: typeclass.name,
          type: typesText(ctx, sought),
        })
        .help(...extendingHelp(ctx, sought, node, passedOver), ...(keep ? [keep] : []))
        .emit();
      return;
    }
  }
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
  asked: Pick<InstanceType, "typeclass"> & Asked,
  failure: Failure,
  derive: (typeclass: TypeclassRef) => TryDerive | undefined,
  { notes = [], askedIn }: { readonly notes?: readonly string[]; readonly askedIn?: AskedIn } = {}
): void {
  const { sought, steps } = failure;
  if (failure.why === "ambiguous") {
    reportAmbiguous(ctx, at, failure, [...stepNotes(ctx, steps), ...notes]);
    return;
  }
  const text = failureText(ctx, failure, { at, askedIn });
  const { typeclass } = sought;
  // Each other reason has a help of its own.
  const isMissing = !text.help;
  const extending = isMissing ? extendingHelp(ctx, sought, at) : [];
  const tryDerive = derive(typeclass);
  const builder = ctx
    .diagnostic(TS9001)
    .at(at)
    .withArgs({
      typeclass: asked.typeclass.name,
      type: typesText(ctx, { ...asked, text: asked.text ?? forText(ctx, asked) }),
    });
  for (const note of [...text.notes, ...notes]) builder.note(note);
  const help = text.help ?? deriveHelp(ctx, sought, tryDerive);
  const fix =
    isMissing && tryDerive
      ? undecided(addDeriveFix(ctx, typeclass, [sought.type], tryDerive), extending)
      : text.fix;
  builder
    .help(...extending, text.orElse ? `${help}, or ${text.orElse}` : help)
    .fix(fix)
    .emit();
}

/** What to say of the instances that nearly are for `type`, and what to do about one: `advice`. */
export function nearNotes(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type | undefined,
  /** Those that would need a type annotation to be compared. */
  unread: readonly ScannedInstance[],
  advice?: string
): string[] {
  const isOpen = !type || !!(type.flags & ts.TypeFlags.TypeParameter);
  const near = isOpen ? [] : findNearInstances(ctx, typeclass, type, at, true);
  // One that is derived has a type beside it, and its own error where it is.
  const tagged = unread.filter(({ detectedVia }) => detectedVia === "impl-tag");
  return [
    ...tagged.map(({ exportName, forTypeString }) => {
      const own = `${typeclass.name}<${forTypeString}>`;
      return (
        `'${exportName}' may be for this type, but its tag, @impl ${own}, can't be compared ` +
        `with it. Annotate it: const ${exportName}: ${own}`
      );
    }),
    ...near.map((why) => (advice ? `${why}. ${advice}` : why)),
  ];
}

/** A use that nothing was found for, and that can't be derived in its place either. */
export interface NoInstance {
  readonly typeclass: TypeclassRef;
  /** Undefined for a type that a macro wrote, which has no type here. */
  readonly type: ts.Type | undefined;
  /** The type as the messages write it, and all that the typeclass is applied to. */
  readonly typeName: string;
  readonly allTypes: string;
  /** What the lookup asked for. What can be done about that comes first. */
  readonly sought: InstanceType | undefined;
  readonly askedIn?: AskedIn;
  readonly derivation: DerivationResult;
  readonly attempts: ResolutionAttempt[];
  readonly derive: (typeclass: TypeclassRef) => TryDerive | undefined;
  /** What the instance is for: `implicit parameter: S`. */
  readonly forParameter?: string;
  /** The instances that would need a type annotation to be compared. */
  readonly unread?: readonly ScannedInstance[];
  /** What to do about an instance for a type that is only close. */
  readonly nearAdvice?: string;
}

/**
 * TS9001 for {@link NoInstance}: the use tried to derive one, or has no type to derive one for.
 * {@link reportFailure} is for the rest.
 */
export function reportNoInstance(ctx: MacroContext, at: ts.Node, none: NoInstance): void {
  const { typeclass, type, typeName, allTypes, derivation, attempts, forParameter } = none;
  const { sought, askedIn, unread = [] } = none;
  const { name } = typeclass;
  const what = `${name}<${allTypes}>`;
  // Where it could come from: a value without a tag, another module, or the caller of `at`.
  const elsewhere = sought
    ? withRemedy(ctx, untaggedText(ctx, sought), sought, at, askedIn)
    : { notes: [] };
  const extending = sought && !elsewhere.help ? extendingHelp(ctx, sought, at) : [];
  const remedy = derivationRemedy(ctx, typeclass, derivation, none.derive, at);
  const wholes = type ? instancesForWhole(ctx, { typeclass, type }) : [];
  const nearAdvice = none.nearAdvice ?? (type && nearInstanceAdvice(ctx, name, type));
  const notes = [
    ...derivationNotes(ctx, derivation, what, attempts),
    ...(forParameter ? [forParameter] : []),
    ...wholes.map((whole) => forWholeNote(ctx, whole, type!)),
    ...elsewhere.notes,
    ...remedy.notes,
    ...nearNotes(ctx, at, typeclass, type, unread, nearAdvice),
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
    .help(...extending, elsewhere.help ?? help())
    .fix(elsewhere.fix ?? undecided(remedy.fix, extending))
    .emit();
}

/** What to add for a type that has no instance: a `@derive`, or an instance written by hand. */
function deriveHelp(
  ctx: MacroContext,
  sought: InstanceType,
  tryDerive: TryDerive | undefined
): string {
  const { typeclass, type } = sought;
  const text = forText(ctx, sought);
  const declaration = ownedDeclaration(ctx, type);
  // An empty list: nothing is missing, and it still can't be derived.
  if (declaration?.name && tryDerive && tryDerive(type, declaration)?.length !== 0) {
    return `Add \`/** @derive(${typeclass.name}) */\` to ${text} (${lineOf(declaration.name)})`;
  }
  const name = freeInstanceName(ctx, typeclass.name, text);
  const applied = appliedText(ctx, sought);
  // TypeScript has no `Functor<Array>` for an annotation, so the tag says it.
  return isHktTypeclass(ctx.program, typeclass)
    ? `Declare one: /** @impl ${applied} */ const ${name} = …`
    : `Declare one: /** @impl */ const ${name}: ${applied} = …`;
}
