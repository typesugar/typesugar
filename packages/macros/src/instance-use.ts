/**
 * What every use of an instance does with the answer of the lookup: `summon`, `implicit()` and a
 * method call. The warnings, and then the code or the error.
 */

import type * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { buildFound } from "./instance-emission.js";
import type { CalledExtension } from "./extension-imports.js";
import type { TryDerive } from "./instance-fixes.js";
import { isOnlyMissing, type ForArguments, type NotFound } from "./instance-lookup.js";
import {
  buildImportedReference,
  buildModuleReferenceAt,
  reportAmbiguousScopeHits,
} from "./instance-resolver.js";
import { nearNotes, reportBroughtInParts, reportFailure } from "./instance-messages.js";
import type { AskedIn } from "./instances-elsewhere.js";
// remove-in 0.7.0: this, with TS9054
import { reportOtherInstance } from "./previous-answers.js";
import type { MethodInstance, Receiver } from "./method-instance.js";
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
/** What 0.5 went by for a call of a method: `extend(x).show()` and `x.show()`. */
export interface MethodBefore {
  /** `show` */
  readonly method: string;
  readonly receiver: Receiver;
  /** The typeclasses whose nearest instance it took, and the types that it looked for, in turn. */
  readonly typeclasses: readonly TypeclassRef[];
  readonly types: readonly ts.Type[];
  /**
   * `x.show()` was the value's own, whatever instance there is. Of a member of type `any`, only if no
   * extension fits. For `extend(x)` its instance came first.
   */
  readonly isOwn: boolean;
  /** The extension that it called: `x.show()` before the nearest instance, `extend(x).show()` after it. */
  readonly extension?: CalledExtension | "ambiguous";
  readonly isExtend: boolean;
  /** With the receiver. Undefined where that isn't known. */
  readonly argumentCount?: number;
  /** Asks again what the call gets now. */
  readonly again: () => readonly MethodInstance[];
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
