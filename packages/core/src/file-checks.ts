/**
 * Checks that read a whole source file, not one macro call.
 *
 * A package's `./macros` entry registers one when a rule must hold everywhere
 * its types are used, macros or no macros (type-system: a cast to a refined
 * type). The transformer runs every registered check on each file it
 * processes, on the source as written, and reports what they find with the
 * macros' own diagnostics: in builds, `typesugar check` and the editor.
 *
 * A file that opts out of typesugar (`"use no typesugar"`) is not checked.
 */

import type { MacroContext } from "./types.js";
import { startCrossFileReads } from "./cross-file-facts.js";
import { forgetUsedDirectives } from "./expected-errors.js";
import { forgetUsedBindings } from "./used-bindings.js";
import { sharedAcrossBuilds } from "./shared-state.js";

export interface FileCheck {
  /** The package that declares the check; with `name`, its identity. */
  readonly module: string;
  readonly name: string;
  /** Read `ctx.sourceFile` and report through `ctx`. */
  check(ctx: MacroContext): void;
}

const checks = (): Map<string, FileCheck> =>
  sharedAcrossBuilds("fileChecks@1", () => new Map<string, FileCheck>());

/** Register a check. The same one again (another build of its package) changes nothing. */
export function registerFileCheck(check: FileCheck): void {
  const key = `${check.module}#${check.name}`;
  if (!checks().has(key)) checks().set(key, check);
}

/** Run every registered check on `ctx.sourceFile`: the first step of its expansion. */
export function runFileChecks(ctx: MacroContext): void {
  forgetUsedDirectives(ctx.sourceFile);
  forgetUsedBindings(ctx.sourceFile);
  startCrossFileReads(ctx.program, ctx.sourceFile);
  for (const { module, name, check } of checks().values()) {
    try {
      check(ctx);
    } catch (e) {
      ctx.reportWarning(
        ctx.sourceFile,
        `${module}'s check "${name}" failed on this file, so nothing it looks for was reported: ` +
          (e instanceof Error ? e.message : String(e))
      );
    }
  }
}
