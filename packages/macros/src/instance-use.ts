/**
 * What every use of an instance does with the answer of the lookup: `summon`, `implicit()` and a
 * method call. The warnings, and then the code or the error.
 */

import type * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import type { TryDerive } from "./instance-fixes.js";
import {
  isOnlyMissing,
  type ForArguments,
  type NotFound,
  type PlacedInstance,
} from "./instance-lookup.js";
import {
  buildImportedReference,
  buildModuleReferenceAt,
  reportAmbiguousScopeHits,
} from "./instance-resolver.js";
import { nearNotes, reportBroughtInParts, reportFailure } from "./instance-messages.js";
import type { AskedIn } from "./instances-elsewhere.js";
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
  /** The use goes on with what is only missing, such as to derive it, so that is no error yet. */
  readonly keepsMissing?: boolean;
  /** What the fix of an error asks the derivation of a typeclass. */
  readonly derive: (typeclass: TypeclassRef) => TryDerive | undefined;
  /** Asks for the same in the types of another program. */
  readonly askedIn?: AskedIn;
  /** Last in an error. */
  readonly notes?: readonly string[];
  /** What to do about an instance for a type that is only close. */
  readonly nearAdvice?: string;
  // remove-in 0.7.0: this and InstanceBefore, which only TS9054 reads
  readonly before?: InstanceBefore;
  // remove-in 0.7.0: this, with TS9054
  /** Says itself what 0.5 used, for a method. It gets the instances that TS9053 has named. */
  readonly reportChange?: (known: readonly PlacedInstance["identity"][]) => void;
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
}

/** The code for the use at `at`, or what is missing if it `keepsMissing`. Undefined after an error. */
export function useInstance(
  ctx: MacroContext,
  at: ts.Node,
  use: InstanceUse
): { readonly expression: ts.Expression } | NotFound | undefined {
  const { typeclass, wanted, again, result = again(), keepsMissing, derive, notes = [] } = use;
  if (result.kind === "ambiguous") {
    const { typeChecker } = ctx;
    const names = wanted.map(({ type }) => (type ? typeChecker.typeToString(type) : "unknown"));
    reportAmbiguousScopeHits(ctx, at, typeclass.name, names.join(", "), result.hits);
    return undefined;
  }
  const known =
    result.kind === "found" ? reportBroughtInParts(ctx, at, result.found, result.without) : [];
  // remove-in 0.7.0: this call, with TS9054, and what `reportBroughtInParts` gives for it
  if (use.reportChange) use.reportChange(known);
  else reportOtherInstance(ctx, at, use, result, known);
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
  const { failure, unread } = result;
  const isMissing = isOnlyMissing(failure);
  if (keepsMissing && isMissing) return result;
  const [{ type = failure.sought.type }, ...rest] = wanted;
  const asked = { typeclass, type, others: { types: rest.map((w) => w.type) } };
  const near = isMissing ? nearNotes(ctx, at, typeclass, type, unread, use.nearAdvice) : [];
  reportFailure(ctx, at, asked, failure, derive, {
    notes: [...notes, ...near],
    askedIn: use.askedIn,
  });
  return undefined;
}
