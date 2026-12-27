/**
 * The instance that would fit if the file imported it, for the message that there is none. It is in
 * a module of the project, or in another entry of the typeclass's package than its main one:
 * `graph/links` for a `GraphLike` of `graph`. No file may import that, and then the program doesn't
 * have it. So it is looked for in a second program that does.
 *
 * Only errors ask this. A lookup never uses what is found here.
 */

import * as ts from "typescript";
import {
  declaringFiles,
  getOrCreateWeak,
  importOf,
  isOwnSourceFile,
  packageEntriesOf,
  packageFolderOf,
  packageModule,
  packageNameOfSourceFile,
  packageVersionOfSourceFile,
  programWithInsertions,
  recordProjectRead,
  resolveModuleFileName,
  type TypeclassRef,
} from "@typesugar/core";
import type { InstanceType } from "./generic-instance.js";
import {
  choose,
  fittingFor,
  isDefaultExport,
  nameOf,
  placed,
  type PlacedInstance,
} from "./instance-lookup.js";
import {
  type AskingContext,
  asScopeInstances,
  askingContext,
  importedModules,
  scanWarnings,
  type ImportMapEntry,
  type ScopeInstance,
} from "./instance-resolver.js";
import { instanceScanner, isAutomatic, type ScannedInstance } from "./instance-scanner.js";
import { instanceTypeclassRef, sameTypeclassRef } from "./typeclass-identity.js";

/** What is sought, in the types of another program that has the same files. */
export type AskedIn = (ctx: AskingContext) => InstanceType | undefined;

/** An instance, and how the file can import it. */
export interface Elsewhere {
  readonly module: string;
  /** What the module exports it as, or for a default export its own name. */
  readonly name: string;
  readonly isDefault: boolean;
}

/** An entry of a package: `graph/links`. */
interface Entry {
  readonly specifier: string;
  readonly fileName: string;
}

/** Undefined when none fits, or two fit equally well. */
export function instanceElsewhere(
  ctx: AskingContext,
  sought: InstanceType,
  askedIn?: AskedIn
): Elsewhere | undefined {
  recordProjectRead(); // Any file may declare one.
  const entries = entriesOf(ctx, sought.typeclass);
  const isLoaded = (e: Entry): boolean => !!ctx.program.getSourceFile(e.fileName);
  const loaded = importable(ctx, sought.typeclass, entries.filter(isLoaded));
  const found = bestOfThose(ctx, sought, loaded);
  if (found || !askedIn || !isOwnSourceFile(ctx.sourceFile)) return found;
  const missing = entries.filter((e) => !isLoaded(e));
  if (missing.length === 0) return undefined;
  const there = askingContext(programWith(ctx.program, missing), ctx.sourceFile);
  const same = askedIn(there);
  return same && bestOfThose(there, same, exportedBy(there, same.typeclass, missing));
}

/** The instance for exactly `type` that the typeclass's own package has, imported or not. */
export function shippedInstance(
  ctx: AskingContext,
  typeclass: TypeclassRef,
  type: ts.Type
): PlacedInstance | undefined {
  const all = onlyOnce(exportedBy(ctx, typeclass, entriesOf(ctx, typeclass)));
  const exact = all.filter((i) => fittingFor(ctx, { typeclass, type }, i)?.fit === 3);
  return exact.length === 1 ? exact[0] : undefined;
}

/** An instance of a typeclass that is installed twice, for the other copy. */
export interface OfOtherCopy {
  readonly instance: PlacedInstance;
  readonly packageName: string;
  /** The version of the instance's copy, and of the one that is asked for. */
  readonly has: string;
  readonly needs: string;
}

/**
 * The first that the file has or imports, for the type that `sought` starts with. Two copies have no
 * declaration in common, so their typeclasses are compared by package and name. Only a message uses it.
 */
export function instanceOfOtherCopy(
  ctx: AskingContext,
  { typeclass, type }: InstanceType
): OfOtherCopy | undefined {
  const { program, typeChecker: checker, sourceFile } = ctx;
  const homeOf = (tc: TypeclassRef): ts.SourceFile | undefined =>
    tc.symbol && declaringFiles(tc.symbol)[0];
  const home = homeOf(typeclass);
  const packageName = home && packageNameOfSourceFile(home);
  if (!packageName) return undefined;
  const folder = packageFolderOf(program, home);
  const versionOf = (file: ts.SourceFile): string =>
    packageVersionOfSourceFile(program, file) ?? "";
  const warn = scanWarnings(ctx);
  const all: { readonly scanned: readonly ScannedInstance[]; readonly entry?: ImportMapEntry }[] = [
    { scanned: instanceScanner.scanLocalFile(checker, sourceFile, program, warn) },
    ...importedModules(ctx).map((entry) => ({
      scanned: instanceScanner.scanModule(checker, entry.module, entry.resolvedPath, program, warn),
      entry,
    })),
  ];
  for (const { scanned, entry } of all) {
    for (const given of scanned.filter(isAutomatic)) {
      const other = instanceTypeclassRef(given);
      const otherHome = homeOf(other);
      if (!otherHome || other.name !== typeclass.name || sameTypeclassRef(other, typeclass))
        continue;
      if (packageNameOfSourceFile(otherHome) !== packageName) continue;
      if (packageFolderOf(program, otherHome) === folder) continue; // two typeclasses of one name
      const source = entry ? "module-scan" : "local-scope";
      const [instance] = asScopeInstances(ctx, [given], other, source, entry).map((i) =>
        placed(ctx, other, i)
      );
      if (!instance || !fittingFor(ctx, { typeclass: other, type }, instance)) continue;
      return { instance, packageName, has: versionOf(otherHome), needs: versionOf(home) };
    }
  }
  return undefined;
}

function bestOfThose(
  ctx: AskingContext,
  sought: InstanceType,
  all: readonly PlacedInstance[]
): Elsewhere | undefined {
  const fitting = onlyOnce(all).flatMap((instance) => fittingFor(ctx, sought, instance) ?? []);
  if (fitting.length === 0) return undefined;
  const { best, tie } = choose(ctx, fitting);
  if (tie) return undefined;
  const { resolved } = best.instance;
  return {
    module: resolved.importSpecifier!,
    name: nameOf(best.instance),
    isDefault: isDefaultExport(resolved),
  };
}

/** An instance that several modules export, only from the first. */
function onlyOnce(all: readonly PlacedInstance[]): PlacedInstance[] {
  return all.filter((i, at) => all.findIndex((j) => j.identity === i.identity) === at);
}

/** Those of `tc` that the file could import from the program's modules. */
function importable(
  ctx: AskingContext,
  tc: TypeclassRef,
  entries: readonly Entry[]
): PlacedInstance[] {
  const { program, typeChecker: checker, sourceFile } = ctx;
  const imported = new Set(importedModules(ctx).map((entry) => entry.resolvedPath));
  const files = program
    .getSourceFiles()
    .filter((f) => f !== sourceFile && !imported.has(f.fileName) && f.text.includes("@impl"));
  const others = files.flatMap((file) =>
    instancesOf(ctx, tc, file).flatMap((i): PlacedInstance[] => {
      const name = i.origin && ts.getNameOfDeclaration(i.origin as ts.Declaration);
      const symbol = name && checker.getSymbolAtLocation(name);
      const from = symbol && importOf(program, checker, sourceFile, symbol);
      if (!from) return [];
      return [placed(ctx, tc, { ...i, exportName: from.name, importSpecifier: from.module })];
    })
  );
  return [...exportedBy(ctx, tc, entries), ...others];
}

/** Those of `tc` that `entries` of its package export. */
function exportedBy(
  ctx: AskingContext,
  tc: TypeclassRef,
  entries: readonly Entry[]
): PlacedInstance[] {
  return entries.flatMap(({ specifier: importSpecifier, fileName }) => {
    const file = ctx.program.getSourceFile(fileName);
    if (!file) return [];
    return instancesOf(ctx, tc, file).map((i) => placed(ctx, tc, { ...i, importSpecifier }));
  });
}

/** Those of `tc` that `file` exports: not the companions of its types, which come with the type. */
function instancesOf(ctx: AskingContext, tc: TypeclassRef, file: ts.SourceFile): ScopeInstance[] {
  const { program, typeChecker: checker } = ctx;
  const module = checker.getSymbolAtLocation(file);
  if (!module) return [];
  const scanned = instanceScanner
    .scanModule(checker, module, file.fileName, program, scanWarnings(ctx))
    .filter((i) => isAutomatic(i) && !i.exportName.includes("."));
  return asScopeInstances(ctx, scanned, tc, "module-scan");
}

/** The entries of the package that declares `tc`, as far as the file can import them. */
function entriesOf({ program, sourceFile }: AskingContext, tc: TypeclassRef): Entry[] {
  const [declaring] = tc.symbol ? declaringFiles(tc.symbol) : [];
  if (!declaring) return [];
  return packageEntriesOf(program, declaring).flatMap((specifier) => {
    const fileName =
      packageModule(program, specifier, sourceFile, declaring)?.fileName ??
      resolveModuleFileName(program, specifier, sourceFile);
    return fileName && /\.[cm]?tsx?$/.test(fileName) ? [{ specifier, fileName }] : [];
  });
}

const programsWith = new WeakMap<ts.Program, Map<string, ts.Program>>();

/** `program`, with `entries` too. */
function programWith(program: ts.Program, entries: readonly Entry[]): ts.Program {
  const made = getOrCreateWeak(programsWith, program, () => new Map<string, ts.Program>());
  const files = entries.map((e) => e.fileName);
  const key = files.join("\0");
  let wider = made.get(key);
  if (!wider) made.set(key, (wider = programWithInsertions(program, new Map(), {}, files)));
  return wider;
}
