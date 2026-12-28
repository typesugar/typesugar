/** A name that generated code takes from this package. BUILD-TIME ONLY (imports `typescript`). */

import type * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";

/** What `@typesugar/sql` exports as `name`, imported if the file doesn't. */
export function runtimeRef(ctx: MacroContext, name: string): ts.Identifier {
  // A node can only be in one place, and `ensureImport` may give the same one again.
  return ctx.factory.createIdentifier(ctx.ensureImport(name, "@typesugar/sql").text);
}
