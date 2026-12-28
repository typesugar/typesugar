/**
 * What a message says to write to have another instance (TS9053, TS9054).
 *
 * One rule: a line is only given if following it gives what it promises. So the
 * lookup is asked again as if the line were there ({@link supposing}), and the
 * first way that works is the one to print. If none does, there is no line.
 */

import * as ts from "typescript";
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import { isSyntheticNode, topLevelNames } from "@typesugar/core";
import { freeInstanceName } from "./derived-in-place.js";
import type { OtherTypes } from "./generic-instance.js";
import { addTagFix } from "./instance-fixes.js";
import {
  fittingFor,
  foundText,
  isDefaultExport,
  isTakenApart,
  nameOf,
  type Fitting,
  type Found,
  type Part,
  type PlacedInstance,
} from "./instance-lookup.js";
import { isAutomatic, type ScannedInstance } from "./instance-scanner.js";
import { isReadable } from "./instance-resolver.js";
import { instanceNameIn, typeclassNameIn, type TypeclassName } from "./names-in-file.js";
import { supposing, type ImportedName, type Supposed } from "./supposed.js";
import { isNamedInTag } from "./tag-agreement.js";
import { isPartOfUnion } from "./type-matching.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** An instance to have, with those that it needs. */
export type Target = Pick<Found, "instance" | "needs">;

/** `instance`, which needs no others. */
export function alone(instance: PlacedInstance): Target {
  return { instance, needs: [] };
}

/** A use of an instance that a message is about. */
export interface Use {
  readonly typeclass: TypeclassRef;
  /** What it is applied to here. Undefined for a type that the checker has none for. */
  readonly types: readonly (ts.Type | undefined)[];
  readonly others?: OtherTypes;
  /** Where it is, if the line has to say that it goes below something further down in the file. */
  readonly at?: ts.Node;
  /**
   * Asks the lookup again: does the use get `target`, and is there no such warning any more?
   * Only called with a line that is supposed to be there.
   */
  readonly gets: (target?: Target) => boolean;
}

/** The ways to have an instance, the shortest first. */
export type Way = "tag" | "import" | "declare" | "untag";

export interface Advice {
  readonly way: Way;
  readonly help: string;
  readonly fix?: DiagnosticFix;
}

/** The words of a line. */
interface AdviceWords {
  /** `To use it`. */
  readonly to: string;
  /** Said of a line that is only for this file: `here`. */
  readonly where?: string;
  /** Names that the message uses for something else. */
  readonly taken?: readonly string[];
  /** The instance that is used now: without its tag, `target` may be. */
  readonly now?: PlacedInstance;
}

/**
 * The first of `ways` that gives `target` for `use`, or undefined if none does.
 * No `target` is what a derive does in place, without an instance.
 */
export function adviceFor(
  ctx: MacroContext,
  use: Use,
  target: Target | undefined,
  { to, where, taken = [], now }: AdviceWords,
  ways: readonly Way[] = ["tag", "import", "declare", "untag"]
): Advice | undefined {
  const { instance } = target ?? {};
  const isTagged = !!instance && isAutomatic(instance.resolved);
  const works = (line: Omit<Supposed, "file">): boolean =>
    supposing({ file: ctx.sourceFile, ...line }, () => use.gets(target));
  const given: Record<Way, () => Advice | undefined> = {
    tag: () => {
      const on = instance && !isTagged && ownConstant(ctx, instance);
      if (!on || !works({ tag: { on, isThere: true } })) return undefined;
      return { way: "tag", help: `${to}, add /** @impl */ above it`, fix: addTagFix(instance) };
    },
    import: () => {
      const name = isTagged && instance.place > 2 && importedName(instance);
      // The file can have the name for something else.
      if (!name || topLevelNames(ctx.sourceFile).has(name.name)) return undefined;
      if (!works({ imports: [name] })) return undefined;
      const nearer = "Other uses in this file can change too";
      if (name.isDefault) {
        const line = `import ${name.name} from "${name.module}"`;
        return { way: "import", help: `${to}, import it: ${line}. ${nearer}` };
      }
      const it = to.endsWith(` ${name.name}`) ? "it" : name.name;
      return { way: "import", help: `${to}, import ${it} by name. ${nearer}` };
    },
    declare: () => {
      const line = target && declaration(ctx, use, target, taken);
      if (!line || !works(line.supposed)) return undefined;
      return { way: "declare", help: `${to}${where ? ` ${where}` : ""}, ${line.text}` };
    },
    untag: () => {
      const on = now && ownConstant(ctx, now);
      if (!on || !works({ tag: { on, isThere: false } })) return undefined;
      const name = nameOf(now);
      const help = `${to}, remove the @impl tag from ${name}. Other uses of ${name} change too`;
      return { way: "untag", help };
    },
  };
  for (const way of ways) {
    const advice = given[way]();
    if (advice) return advice;
  }
  return undefined;
}

/** Is `origin` in the project's own sources, which can be changed? */
export function isOfProject({ program }: MacroContext, origin: ts.Node): boolean {
  const file = origin.getSourceFile();
  return !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file);
}

/** The constant or the function that an `@impl` tag of `instance` is on, if it can be changed. */
function ownConstant(ctx: MacroContext, { resolved }: PlacedInstance): ts.Node | undefined {
  const { origin } = resolved;
  const isTagged =
    !!origin && (ts.isVariableDeclaration(origin) || ts.isFunctionDeclaration(origin));
  return isTagged && isOfProject(ctx, origin) ? origin : undefined;
}

/** What to import to have the name of `instance`. */
export function importedName(instance: PlacedInstance): ImportedName | undefined {
  const { exportName, importSpecifier: module } = instance.resolved;
  if (!module) return undefined;
  if (isDefaultExport(instance.resolved))
    return { name: nameOf(instance), module, isDefault: true };
  return { name: exportName.split(".")[0], module };
}

/** Do `a` and `b` stand for the same instance, made of the same ones? One that is declared has no needs. */
export function isSameTarget(a: Part | Target, b: Part | Target): boolean {
  if (isTakenApart(a) || isTakenApart(b)) return isTakenApart(a) && isTakenApart(b);
  if (a.instance.identity !== b.instance.identity) return false;
  return (
    !a.instance.resolved.generic ||
    a.needs.every((n, i) => !!b.needs[i] && isSameTarget(n, b.needs[i]))
  );
}

/** `declare: /** @impl *\/ const eqMoney: Eq<Money> = Money.Eq;`, and how the lookup reads that. */
function declaration(
  ctx: MacroContext,
  { typeclass, types, others, at }: Use,
  target: Target,
  taken: readonly string[]
): { readonly text: string; readonly supposed: Omit<Supposed, "file"> } | undefined {
  const { sourceFile } = ctx;
  const { origin, detectedVia, source } = target.instance.resolved;
  const [type] = types;
  const written = types.map((t) => t && writtenHere(ctx, t));
  if (!origin || !type || !written.every((t) => t !== undefined)) return undefined;
  // Its value has to take all that the type does: one for `X` throws for the `null` of an `X | null`.
  // The line writes the types, also those that the call infers.
  const asWritten = others && {
    ...others,
    fitsOf: (fitting: Fitting) => others.fitsOf(fitting, true),
  };
  // One for a union with the type takes it too.
  const takes =
    fittingFor(ctx, { typeclass, type, others: asWritten }, target.instance) ||
    isPartOfUnion(ctx.typeChecker, type, target.instance.resolved.forType);
  if (!takes) return undefined;
  const names = namesIn(ctx, typeclass, target);
  if (!names) return undefined;
  const typeText = written.join(", ");
  const value = textInFile(ctx, target);
  const name = constantName(ctx, typeclass, typeText, [...names.all, ...taken]);
  const line = declarationLine(names.typeclass, name, typeText, value);
  const later = at && lastBelow(ctx, target, at);
  const declared: ScannedInstance = {
    typeclassName: typeclass.name,
    typeclass: typeclass.symbol,
    typeclassModule: typeclass.symbol ? undefined : typeclass.module,
    forTypeString: written[0]!,
    forType: type,
    tagArguments: types.length > 1 ? types : undefined,
    exportName: name,
    sourceModule: sourceFile.fileName,
    // The value of a companion that the file has yet to make comes no earlier under another name.
    detectedVia: source === "local-scope" && detectedVia === "derived" ? "derived" : "impl-tag",
    origin,
  };
  // remove-in 0.7.0: `before`, with TS9054. 0.5 read an annotation with one type only.
  const before = { ...declared, forType: undefined };
  return {
    text: `${names.how.map((h) => `${h} and `).join("")}declare${later ? ` below ${later}` : ""}: ${line}`,
    supposed: {
      declares: types.length > 1 ? { ...declared, before } : declared,
      imports: names.imports,
    },
  };
}

/** `type` as the top of the file can write it, or undefined if it has no name there. */
function writtenHere({ typeChecker, program, sourceFile }: MacroContext, type: ts.Type) {
  const { AllowUniqueESSymbolType } = ts.TypeFormatFlags;
  const here = typeChecker.typeToString(type, sourceFile, AllowUniqueESSymbolType);
  if (here.includes("import(")) return undefined;
  // `here` has the file's names, `I` for `import { Imp as I }`, but not all aliases.
  return [typeChecker.typeToString(type), here].find(
    (text) => isNamedInTag(program, text, type, sourceFile) !== false
  );
}

/** `foundText` of `part` with the names that the file has for what it is made of. */
export function textInFile(ctx: MacroContext, part: Part | Target): string {
  return foundText(part, (instance) => instanceNameIn(ctx, instance));
}

/** The last thing that `target` is made of and that the file declares below `at`. */
function lastBelow({ sourceFile }: MacroContext, target: Target, at: ts.Node): string | undefined {
  const use = ts.getOriginalNode(at);
  if (isSyntheticNode(use)) return undefined;
  let last: { readonly end: number; readonly name: string } | undefined;
  const read = (part: Part | Target): void => {
    if (isTakenApart(part)) return;
    const { origin } = part.instance.resolved;
    const isBelow = origin?.getSourceFile() === sourceFile && origin.pos > use.pos;
    if (isBelow && origin.end > (last?.end ?? 0)) {
      last = { end: origin.end, name: nameOf(part.instance).split(".")[0] };
    }
    part.needs.forEach(read);
  };
  read(target);
  return last?.name;
}

/** The names that a line with `typeclass` and `target` needs. */
interface LineNames {
  readonly typeclass: string;
  /** The names of the instances. */
  readonly all: readonly string[];
  /** What to do first for the file to have them all. */
  readonly how: readonly string[];
  readonly imports: readonly ImportedName[];
}

/** {@link LineNames}, or undefined if the file can't have one of them. */
function namesIn(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  target: Target
): LineNames | undefined {
  const written = typeclassNameIn(ctx, typeclass);
  if (!written) return undefined;
  const all = new Set<string>();
  const imports = new Map<string, ImportedName>();
  const typeOnly = new Set<string>();
  const inFile = topLevelNames(ctx.sourceFile);
  const read = (part: Part | Target): boolean => {
    if (isTakenApart(part)) return false;
    const { instance, needs } = part;
    const { resolved, place } = instance;
    if (!isReadable(ctx, resolved, undefined)) return false;
    const own = instanceNameIn(ctx, instance);
    const [name] = own.split(".");
    all.add(name);
    if (place > 2 && own === nameOf(instance)) {
      const imported = importedName(instance);
      if (!imported || inFile.has(name)) return false;
      imports.set(name, imported);
    } else if (resolved.typeOnlyImport) typeOnly.add(name);
    return needs.every(read);
  };
  if (!read(target)) return undefined;
  return {
    typeclass: written.name,
    all: [...all],
    how: [
      ...[...typeOnly].map((name) => `import ${name} without \`type\``),
      ...importLines([...imports.values()]),
      ...typeclassImport(written),
    ],
    imports: [...imports.values()],
  };
}

/** One import for each module, and one for each default export. */
function importLines(names: readonly ImportedName[]): string[] {
  const byModule = new Map<string, string[]>();
  for (const { name, module, isDefault } of names) {
    if (!isDefault) byModule.set(module, [...(byModule.get(module) ?? []), name]);
  }
  return [
    ...names.filter((n) => n.isDefault).map((n) => `import ${n.name} from "${n.module}"`),
    ...[...byModule].map(([module, some]) => `import { ${some.join(", ")} } from "${module}"`),
  ];
}

const typeclassImport = ({ name, module }: TypeclassName): string[] =>
  module ? [`import type { ${name} } from "${module}"`] : [];

/** A name for a constant that the file and the message don't use: `myEqString` beside `eqString`. */
function constantName(
  ctx: MacroContext,
  typeclass: Pick<TypeclassRef, "name">,
  type: string,
  taken: readonly string[]
): string {
  const name = freeInstanceName(ctx, typeclass.name, type);
  return taken.includes(name) ? `my${name[0].toUpperCase()}${name.slice(1)}` : name;
}

/**
 * The line that makes `instance` the one of the file for a type, with what to do first for the file
 * to have the names in it. Undefined if it can't have them. `call` is what a function needs after its
 * name.
 */
export function declarationOf(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  type: string,
  instance: PlacedInstance,
  call = ""
): string | undefined {
  const names = namesIn(ctx, typeclass, alone(instance));
  if (!names) return undefined;
  const name = constantName(ctx, typeclass, type, names.all);
  const value = instanceNameIn(ctx, instance) + call;
  const line = declarationLine(names.typeclass, name, type, value);
  return names.how.length > 0 ? `${line} (first ${names.how.join(" and ")})` : line;
}

function declarationLine(typeclass: string, name: string, type: string, value: string): string {
  return `/** @impl */ const ${name}: ${typeclass}<${type}> = ${value};`;
}
