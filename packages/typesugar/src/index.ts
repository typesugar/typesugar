/**
 * The runtime entry of typesugar: what application code imports.
 *
 * It ends up in application bundles, so it only re-exports the TypeScript-free
 * stubs of `@typesugar/macros/runtime` and must not load the TypeScript
 * compiler, the macro definitions or Node built-ins. The transformer replaces
 * the calls, and loads the macro packages itself.
 *
 * ```ts
 * import "typesugar/required";
 * import { comptime, derive, Eq } from "typesugar";
 *
 * const size = comptime(() => 2 ** 10); // const size = 1024;
 *
 * /** @derive(Eq) *\/
 * class User {
 *   constructor(public id: number, public name: string) {}
 * }
 * // User.Eq.equals(a, b)
 * ```
 *
 * Macro authors: `defineExpressionMacro`, `globalRegistry` and the rest of
 * `@typesugar/core` are at `typesugar/core`; here they are types only.
 * `defineCustomDerive` and `defineSyntaxMacro` are in `@typesugar/macros`.
 *
 * @module
 */

// ============================================================================
// Types
// ============================================================================

// Core types (type-only: no runtime import of @typesugar/core, which loads
// the TypeScript compiler). Value APIs: `typesugar/core`.
export type * from "@typesugar/core";

// HKT marker type (re-exported from @typesugar/type-system for convenience)
export type { _ } from "@typesugar/type-system";

import type { TypesugarConfig } from "@typesugar/core";

/**
 * Helper for type-safe `typesugar.config.ts` files. Identity at runtime
 * (defined here so a config file importing it from "typesugar" does not
 * load the compiler).
 */
export function defineConfig(cfg: TypesugarConfig): TypesugarConfig {
  return cfg;
}

/**
 * @deprecated No-op. Macros are registered by the transformer, which loads
 * macro packages itself; importing "typesugar" no longer registers them.
 * Tests that need the registry populated should `import "@typesugar/macros"`.
 */
export function registerAllMacros(): void {
  // intentionally empty
}

// ============================================================================
// Runtime stubs (what users import; the transformer replaces the calls)
// ============================================================================

export {
  // Typeclass runtime stubs
  typeclass,
  impl,
  instance,
  deriving,
  summon,
  summonAll,
  derived,
  extend,
  implicit,
  // Extension method decorator
  extension,
  // Extension registration
  registerExtensions,
  registerExtension,
  // Comptime
  comptime,
  type ComptimePermissions,
  // Derive
  derive,
  // Operators
  pipe,
  compose,
  flow,
  // Reflect
  reflect,
  typeInfo,
  fieldNames,
  validator,
  type ValidationResult,
  // Conditional compilation
  cfg,
  cfgAttr,
  type CfgBranch,
  // Typed forwarding (PEP-063)
  forward,
  type Advice,
  type InlineAdvice,
  type MethodKeys,
  // File includes
  includeStr,
  includeText,
  includeBytes,
  includeJson,
  // Static assert / compile-time diagnostics
  staticAssert,
  compileError,
  compileWarning,
  // Tail recursion
  tailrec,
  // HKT
  hkt,
} from "@typesugar/macros/runtime";

// What typeInfo<T>() returns
export type { TypeInfo, FieldInfo, MethodInfo, ParameterInfo } from "@typesugar/macros";

// Derive name markers (@derive(Eq, Ord, ...)). These are runtime values
// that survive in user code after expansion (`import { derive, Eq }` is
// kept), so they must come from a TypeScript-free module too. Most are also
// their typeclass's type (`Clone<Point>`): see derive-markers.ts.
export {
  Eq,
  Ord,
  Clone,
  Debug,
  Hash,
  Default,
  Json,
  TypeGuard,
  Show,
  Semigroup,
  Monoid,
} from "./derive-markers.js";
