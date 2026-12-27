/**
 * What every use of an instance does with the answer of the lookup: `summon`, `implicit()` and a
 * method call. The warnings, and then the code or the error.
 */

import type * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import type { TryDerive } from "./instance-fixes.js";
import { isOnlyMissing, type ForArguments, type NotFound } from "./instance-lookup.js";
import {
  buildImportedReference,
  buildModuleReferenceAt,
  reportAmbiguousScopeHits,
} from "./instance-resolver.js";
import { reportBroughtInParts, reportFailure } from "./instance-messages.js";
import { reportOtherInstance, type Asked } from "./previous-answers.js";
import type { TypeclassRef } from "./typeclass-identity.js";

export interface InstanceUse extends Omit<Asked, "result" | "known"> {
  /** The answer, if there is one already. */
  readonly result?: ForArguments;
  /** The use derives what is only missing, so that is no error yet. */
  readonly canDerive?: boolean;
  /** What the fix of an error asks the derivation of a typeclass. */
  readonly derive: (typeclass: TypeclassRef) => TryDerive | undefined;
  /** Last in an error. */
  readonly notes?: readonly string[];
}

/** The code for the use at `at`, or what is missing if it `canDerive` that. Undefined after an error. */
export function useInstance(
  ctx: MacroContext,
  at: ts.Node,
  use: InstanceUse
): { readonly expression: ts.Expression } | NotFound | undefined {
  const { typeclass, wanted, again, result = again(), canDerive, derive, notes } = use;
  if (result.kind === "ambiguous") {
    const { typeChecker } = ctx;
    const names = wanted.map(({ type }) => (type ? typeChecker.typeToString(type) : "unknown"));
    reportAmbiguousScopeHits(ctx, at, typeclass.name, names.join(", "), result.hits);
    return undefined;
  }
  const known =
    result.kind === "found" ? reportBroughtInParts(ctx, at, result.found, result.without) : [];
  // remove-in 0.7.0: this call, with TS9054, and what `reportBroughtInParts` gives for it
  reportOtherInstance(ctx, at, { ...use, result, known });
  if (result.kind === "found") {
    return { expression: buildFound(ctx, result.found, { at, within: at }) };
  }
  if (result.kind === "whole") {
    const { exportName, importSpecifier } = result.resolved;
    return {
      expression: importSpecifier
        ? buildImportedReference(ctx, exportName, importSpecifier)
        : buildModuleReferenceAt(ctx, exportName, at),
    };
  }
  const { failure } = result;
  if (canDerive && isOnlyMissing(failure)) return result;
  const [{ type = failure.sought.type }, ...rest] = wanted;
  const asked = { typeclass, type, others: { types: rest.map((w) => w.type) } };
  reportFailure(ctx, at, asked, failure, derive, notes);
  return undefined;
}
