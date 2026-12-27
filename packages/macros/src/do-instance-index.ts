/**
 * Do-notation instance-module index (PEP-052 Wave 4).
 *
 * Program-wide, registry-free discovery of WHICH module's import provides the
 * do-notation instance for a type-constructor brand — used by the TS9225
 * "no instance in scope" hint to name the exact import to add. Providers
 * self-describe with a `@do-instance-module <specifier>` JSDoc tag on the
 * instance declaration, next to its `@impl`/`@do-methods` tags:
 *
 * ```
 * // @impl FlatMap<Effect>
 * // @do-methods bind=flatMap map=map style=static receiver=Effect
 * // @do-instance-module @typesugar/effect/syntax/do
 * ```
 *
 * The index scans every source file in the program once (cached per
 * `ts.Program`, so watch/LSP rebuilds invalidate naturally), exactly like the
 * typeclass op-index. This can only see providers whose declaration files are
 * REACHABLE in the program — a package nothing imports is invisible, which is
 * why the hint keeps a small table by the package that declares the type
 * (std's DO_INSTANCE_MODULES): the split-package case (the `Effect` TYPE
 * comes from `effect`, the instances from `@typesugar/effect`) means a file
 * can reference the brand without anything pulling the provider's `.d.ts`
 * into the program.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import { baseTypeName, brandMatchesForType, instanceCoversType } from "./instance-resolver.js";
import { instanceScanner, isAutomatic, type ScannedInstance } from "./instance-scanner.js";
import { STD_FLATMAP, STD_PAR_COMBINE } from "./typeclass-identity.js";

const indexCache = new WeakMap<ts.Program, readonly ScannedInstance[]>();

/** The do-notation instances of the program that name a module to import them from. */
function instancesWithModule(program: ts.Program): readonly ScannedInstance[] {
  const cached = indexCache.get(program);
  if (cached) return cached;
  const checker = program.getTypeChecker();
  const found = program
    .getSourceFiles()
    // By text first: most files carry no tag.
    .filter((file) => file.text.includes("@do-instance-module"))
    .flatMap((file) =>
      [STD_FLATMAP, STD_PAR_COMBINE].flatMap((typeclass) =>
        instanceScanner.scanLocalFile(checker, file, program, undefined, typeclass)
      )
    )
    // To import one without a tag brings nothing.
    .filter((inst) => inst.homeModule && isAutomatic(inst));
  indexCache.set(program, found);
  return found;
}

/**
 * The module that a provider names for `brand`'s do-notation instances, if its declaration is
 * reachable in the program. As in the resolver, it is an instance that covers the bind's `type`,
 * or one of the brand's name (`B`, `BF`, `_BTag`) that can't be compared with it.
 */
export function getDoInstanceModule(
  program: ts.Program,
  brand: string,
  type?: ts.Type
): string | undefined {
  const checker = program.getTypeChecker();
  return instancesWithModule(program).find(
    (inst) =>
      (type && instanceCoversType(checker, inst, type, brand)) ??
      brandMatchesForType(baseTypeName(inst.forTypeString), brand)
  )?.homeModule;
}
