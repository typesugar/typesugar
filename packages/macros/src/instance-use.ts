/**
 * What every use of an instance does with the answer of the lookup: `summon`, `implicit()` and a
 * method call. The warnings, and then the code or the error.
 */

import type * as ts from "typescript";
import type { MacroContext, OfferedMethod } from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import type { TryDerive } from "./instance-fixes.js";
import { isOnlyMissing, type ForArguments, type NotFound } from "./instance-lookup.js";
import {
  buildImportedReference,
  buildModuleReferenceAt,
  reportAmbiguousScopeHits,
} from "./instance-resolver.js";
import { reportBroughtInParts, reportFailure } from "./instance-messages.js";
// remove-in 0.7.0: this, with TS9054
import { reportOtherInstance } from "./previous-answers.js";
import type { WantedArgument } from "./type-arguments.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** What a `summon`, an `implicit()` or a call of a method asks for. */
export interface InstanceUse {
  readonly typeclass: TypeclassRef;
  readonly wanted: readonly WantedArgument[];
  /** Looks for it, again if need be. */
  readonly again: () => ForArguments;
  /** The answer, if there is one already. */
  readonly result?: ForArguments;
  /** The use derives what is only missing, so that is no error yet. */
  readonly canDerive?: boolean;
  /** What the fix of an error asks the derivation of a typeclass. */
  readonly derive: (typeclass: TypeclassRef) => TryDerive | undefined;
  /** Last in an error. */
  readonly notes?: readonly string[];
  // remove-in 0.7.0: this and InstanceBefore, which only TS9054 reads
  readonly before?: InstanceBefore;
}

// remove-in 0.7.0: this, with TS9054
/** What else 0.5's lookup went by. */
export interface InstanceBefore {
  /** The declaration that the instance is for, which 0.5 didn't take. */
  readonly exclude?: string;
  /** The whole type that is asked for: `Conv<number, string>`. */
  readonly target?: ts.Type;
  /** 0.5 looked for a `string` too, if nothing was for the literal type: `implicit()` did. */
  readonly isWidened?: boolean;
  readonly method?: MethodBefore;
}

// remove-in 0.7.0: this, with TS9054
/** What 0.5 did for a call of a method: `extend(x).show()` and `x.show()`. */
export interface MethodBefore {
  /** `show()` */
  readonly text: string;
  /** The typeclasses that it looked for, in turn. */
  readonly typeclasses: readonly TypeclassRef[];
  /** The type that it looked for: of an `"a"`, `extend` looked for a `string` only. */
  readonly type: ts.Type;
  /** The import that it called without a lookup. */
  readonly imported?: OfferedMethod["imported"];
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
  reportOtherInstance(ctx, at, use, result, known);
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
