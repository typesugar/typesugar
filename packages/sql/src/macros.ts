/**
 * @typesugar/sql — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry (transitively) imports `typescript` and is loaded by the transformer
 * at build time (via the `./macros` subpath). It must NOT be imported by
 * application runtime code — the runtime values, types, and macro-emitted helpers
 * (`__sql_build`, `sql`, `Fragment`, the query builder, typeclasses, …) live in the
 * package's `.` entry. See PEP-050.
 *
 * Provides the macros `sql` and `sql$`, what `@derive` does for `Read`, `Write` and `Codec`, and
 * the `validateSqlSyntax` macro util.
 */

import { globalRegistry } from "@typesugar/core";

import { sqlMacro } from "./macro.js";
import { sql$Macro } from "./infer-macro.js";
import { registerDerivations } from "./derive.js";

// Re-export the macro definitions + compile-time helpers.
export { sqlMacro } from "./macro.js";
export { sql$Macro } from "./infer-macro.js";
export { validateSqlSyntax } from "./macro-utils.js";

// ============================================================================
// Registration
// ============================================================================

export function register(): void {
  globalRegistry.register(sqlMacro);
  globalRegistry.register(sql$Macro);
  registerDerivations();
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
