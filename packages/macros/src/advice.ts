/**
 * What a message says to write to have another instance, or to have one at all: the line that declares
 * it, a tag, an import.
 *
 * One rule: a line is only given if following it gives what it promises. So the
 * lookup is asked again as if the line were there ({@link supposing}), and the
 * first way that works is the one to print. If none does, there is no line.
 */

import * as ts from "typescript";
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import { topLevelNames } from "@typesugar/core";
import { freeInstanceName } from "./derived-in-place.js";
import type { OtherTypes } from "./generic-instance.js";
import { addTagFix } from "./instance-fixes.js";
import {
  assignedAfter,
  fittingFor,
  foundText,
  isAssignedBefore,
  isTakenApart,
  nameOf,
  type Fitting,
  type Found,
  type Part,
  type PlacedInstance,
} from "./instance-lookup.js";
import { isAutomatic, type ScannedInstance } from "./instance-scanner.js";
import { isReadable } from "./instance-resolver.js";
import { importedName, instanceNameIn, typeclassNameIn } from "./names-in-file.js";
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
  /** Where it is, if the line has to say where in the file it goes. */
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
  const { origin } = target.instance.resolved;
  const [type] = types;
  if (!origin || !type) return undefined;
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
  const line = takes ? lineFor(ctx, { typeclass, types }, target, taken) : undefined;
  const place = at ? placeOfLine(ctx, target, at) : {};
  if (!line || !place) return undefined;
  const declared: ScannedInstance = {
    typeclassName: typeclass.name,
    typeclass: typeclass.symbol,
    typeclassModule: typeclass.symbol ? undefined : typeclass.module,
    forTypeString: line.types[0],
    forType: type,
    tagArguments: types.length > 1 ? types : undefined,
    exportName: line.name,
    sourceModule: ctx.sourceFile.fileName,
    detectedVia: "impl-tag",
    origin,
  };
  // remove-in 0.7.0: `before`, with TS9054. 0.5 read an annotation with one type only.
  const before = { ...declared, forType: undefined };
  const how = [...line.first, `declare${place.below ? ` below ${place.below}` : ""}`].join(" and ");
  return {
    text: `${how}: ${line.text}`,
    supposed: {
      declares: types.length > 1 ? { ...declared, before } : declared,
      imports: line.imports,
    },
  };
}

/**
 * Where the line with `target` goes, for the use at `at`: above the statement that has the use, or
 * `below` the last thing of the file that gives `target` its value, if that comes later. Undefined if
 * the use can run before that.
 */
function placeOfLine(
  ctx: MacroContext,
  target: Target,
  at: ts.Node
): { readonly below?: string } | undefined {
  const statement = statementOf(ts.getOriginalNode(at));
  if (!statement) return {};
  const later = instancesIn(target)
    .filter((instance) => assignedAfter(ctx, instance, statement))
    .map((instance) => ({ instance, after: statementOf(instance.resolved.origin!)! }))
    .sort((a, b) => b.after.end - a.after.end);
  if (later.length === 0) return {};
  const [{ instance, after }] = later;
  return isAssignedBefore(ctx, after, at) ? { below: nameOf(instance).split(".")[0] } : undefined;
}

/** The statement at the top of the file that `node` is in. */
function statementOf(node: ts.Node): ts.Node | undefined {
  return ts.findAncestor(node, ({ parent }) => !!parent && ts.isSourceFile(parent));
}

/** The instances that `part` is made of. */
function instancesIn(part: Part | Target): PlacedInstance[] {
  return isTakenApart(part) ? [] : [part.instance, ...part.needs.flatMap(instancesIn)];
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
  return foundText(part, (i) => instanceNameIn(ctx, i)?.text ?? nameOf(i));
}

/** A line that declares an instance, in the names that the file has. */
interface DeclarationLine {
  /** `/** @impl *\/ const eqMoney: Eq<Money> = Money.Eq;` */
  readonly text: string;
  /** Of the constant. */
  readonly name: string;
  /** What the typeclass is applied to. */
  readonly types: readonly string[];
  /** What to do first for the file to have the names in it. */
  readonly first: readonly string[];
  readonly imports: readonly ImportedName[];
}

/**
 * The line that makes `target` the file's instance for the types of `use`, with a name that isn't one
 * of `taken`. Undefined if the file can't have a name in it.
 */
export function lineFor(
  ctx: MacroContext,
  { typeclass, types }: Pick<Use, "typeclass" | "types">,
  target: Target,
  taken: readonly string[] = []
): DeclarationLine | undefined {
  const written = types.map((t) => t && writtenHere(ctx, t));
  const typeclassName = typeclassNameIn(ctx, typeclass);
  if (!typeclassName || !written.every((t) => t !== undefined)) return undefined;
  const inFile = topLevelNames(ctx.sourceFile);
  const used = new Set<string>();
  const typeOnly = new Set<string>();
  const imports = new Map<string, ImportedName>();
  for (const { resolved, ...placed } of instancesIn(target)) {
    const own = instanceNameIn(ctx, { resolved, ...placed });
    if (!own || !isReadable(ctx, resolved, undefined)) return undefined;
    const [name] = own.text.split(".");
    used.add(name);
    if (own.from) {
      if (inFile.has(name)) return undefined;
      imports.set(name, own.from);
    } else if (resolved.typeOnlyImport) typeOnly.add(name);
  }
  if (typeclassName.from) imports.set(typeclassName.text, typeclassName.from);
  const type = written.join(", ");
  const free = freeInstanceName(ctx, typeclass.name, type);
  // `myEqString` beside `eqString`.
  const isTaken = used.has(free) || taken.includes(free);
  const name = isTaken ? `my${free[0].toUpperCase()}${free.slice(1)}` : free;
  const value = textInFile(ctx, target);
  return {
    text: `/** @impl */ const ${name}: ${typeclassName.text}<${type}> = ${value};`,
    name,
    types: written,
    first: [
      ...[...typeOnly].map((n) => `import ${n} without \`type\``),
      ...importLines([...imports.values()]),
    ],
    imports: [...imports.values()],
  };
}

/** One import for each module, and one for each default export. */
function importLines(names: readonly ImportedName[]): string[] {
  const byModule = new Map<string, ImportedName[]>();
  for (const name of names) {
    if (!name.isDefault) byModule.set(name.module, [...(byModule.get(name.module) ?? []), name]);
  }
  return [
    ...names.filter((n) => n.isDefault).map((n) => `import ${n.name} from "${n.module}"`),
    ...[...byModule].map(([module, some]) => {
      const isTypes = some.every((n) => n.typeOnly);
      const text = some.map((n) => (n.typeOnly && !isTypes ? `type ${n.name}` : n.name)).join(", ");
      return `import ${isTypes ? "type " : ""}{ ${text} } from "${module}"`;
    }),
  ];
}
