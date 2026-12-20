/**
 * Resolution-free syntax-activation fallback for operator and method syntax
 * (PEP-052 Wave 6).
 *
 * `readSyntaxActivationMarkers` (`resolution-scope.ts`) discovers
 * `@syntax-operators`/`@syntax-methods` markers by resolving the imported
 * module via the TypeScript checker (`checker.getSymbolAtLocation`) and
 * reading its JSDoc tags. That resolution fails in hosts with no real module
 * resolution — the `@typesugar/playground` package's in-memory compiler host,
 * or a virtual/synthetic file name outside any real `node_modules` tree — so
 * operator/method activation was silently unavailable there.
 *
 * Label macros are not here: the registry indexes them by their exact
 * `syntaxModule` (`getLabelMacrosForSyntaxModule`), and each file's label
 * table is built from its imports (`resolution-scope.ts`, PEP-066 §6).
 *
 * For typeclass operators/methods specifically (which are NOT
 * `MacroDefinition`s and have no `syntaxModule` field to key off of), this is
 * a small, PROVIDER-DECLARED registry: a package that ships a marker module
 * calls {@link registerSyntaxMarkerFallback} with the exact import specifier
 * and the typeclass names it activates, at the same compile-time load point
 * where it registers its macros. This keeps the knowledge with the
 * declaring package — `@typesugar/core` never hardcodes `@typesugar/std`'s
 * or any third party's module layout, unlike the `KNOWN_DO_INSTANCE_MODULES`
 * static table Wave 5's review flagged for doing exactly that.
 *
 * A provider-declared JSDoc tag (the `@do-instance-module` pattern from Wave
 * 4/5) is not an alternative here: that mechanism scans the PROGRAM for
 * declarations, which by construction cannot see anything in a host that
 * has no real module resolution — the exact hosts this fallback exists for.
 *
 * Consulted by `scanImportsForScope` for every import specifier, additive
 * only (like the do fallback): it can only ADD activations the
 * checker-based scan missed, never remove ones it found.
 */

import { sharedAcrossBuilds } from "./shared-state.js";

/** What a marker module's import activates, by tier. */
export interface SyntaxMarkerFallbackEntry {
  /** Typeclasses whose OPERATOR syntax (tier 3) this specifier activates. */
  operators?: readonly string[];
  /** Typeclasses whose METHOD syntax (tier 2) this specifier activates. */
  methods?: readonly string[];
}

// Shared by the CJS and ESM builds: `./macros` entries register these (F20).
// @2: entries no longer carry labels (PEP-066: the registry indexes label macros).
const syntaxMarkerFallbackRegistry = sharedAcrossBuilds(
  "syntaxMarkerFallbacks@2",
  () => new Map<string, SyntaxMarkerFallbackEntry>()
);

/**
 * Register a resolution-free fallback for a syntax-activation marker module:
 * an import specifier whose text exactly matches `specifier` activates the
 * named typeclasses' operator/method syntax, even when the checker cannot
 * resolve the module. Call this at the same compile-time load point where
 * the declaring package registers its macros (e.g. its `./macros` entry).
 *
 * Merges with any existing entry for the same specifier (union of
 * `operators`/`methods`) rather than replacing it, so two registration calls
 * for the same specifier — e.g. one adding methods, a later one adding
 * operators — compose instead of one clobbering the other.
 */
export function registerSyntaxMarkerFallback(
  specifier: string,
  entry: SyntaxMarkerFallbackEntry
): void {
  const existing = syntaxMarkerFallbackRegistry.get(specifier);
  if (!existing) {
    syntaxMarkerFallbackRegistry.set(specifier, entry);
    return;
  }
  syntaxMarkerFallbackRegistry.set(specifier, {
    operators: [...new Set([...(existing.operators ?? []), ...(entry.operators ?? [])])],
    methods: [...new Set([...(existing.methods ?? []), ...(entry.methods ?? [])])],
  });
}

/** Look up the fallback entry for an import specifier, if one is registered. */
export function getSyntaxMarkerFallback(specifier: string): SyntaxMarkerFallbackEntry | undefined {
  return syntaxMarkerFallbackRegistry.get(specifier);
}

/**
 * Reverse lookup: the registered import specifiers that activate `name` at
 * the given tier, in registration order. Feeds "syntax not activated" hints
 * (TS9804) that name the exact import to add; a typeclass whose provider
 * registered no fallback yields `[]` and the hint falls back to other means.
 */
export function findSyntaxMarkerSpecifiers(
  tier: keyof SyntaxMarkerFallbackEntry,
  name: string
): string[] {
  const out: string[] = [];
  for (const [specifier, entry] of syntaxMarkerFallbackRegistry) {
    if (entry[tier]?.includes(name)) out.push(specifier);
  }
  return out;
}

/** Test-only: clear all registrations. */
export function clearSyntaxMarkerFallbackRegistry(): void {
  syntaxMarkerFallbackRegistry.clear();
}
