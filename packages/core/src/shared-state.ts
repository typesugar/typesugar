/**
 * Module state that must be ONE store per process, whichever build of a
 * typesugar package wrote or reads it.
 *
 * A package's `./macros` entry is loaded with require(), so it registers into
 * the CommonJS builds of @typesugar/core and @typesugar/macros, while the
 * transformer (ESM) reads the ESM builds: two copies of every module-level
 * Map. Anything a `./macros` entry can register (result sources and algebras,
 * derivations, syntax-marker fallbacks, diagnostic suppression rules, type
 * rewrite providers) lives here instead, keyed on globalThis as
 * `globalRegistry` and `instanceScanner` already are (neverthrow case study
 * F20). The key is the store's identity, so two builds of the same module
 * that ask for the same key get the same object.
 */
export function sharedAcrossBuilds<T>(key: string, create: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const slot = `__typesugar_${key}__`;
  return (g[slot] as T | undefined) ?? ((g[slot] = create()) as T);
}
