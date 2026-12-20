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
 *
 * Keys carry a shape version (`"deriveState@1"`). Two different versions of
 * a package can be installed in one process (a nested copy under a package
 * that pins it); they share a store only while its shape is the same. So
 * change the suffix whenever the stored object's shape or meaning changes:
 * two versions then keep separate stores, which is no worse than before F20.
 * Behaviour stored in it counts as shape (a strategy's interface, a class's
 * methods): prefer storing plain data and keeping the code per build.
 *
 * Stores that only work together (a strategy table and the state its
 * strategies read) go under ONE key, so they can't be versioned apart: with
 * separate keys, bumping one would pair one version's table with another's
 * state.
 */
export function sharedAcrossBuilds<T>(key: string, create: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const slot = `__typesugar_${key}__`;
  return (g[slot] as T | undefined) ?? ((g[slot] = create()) as T);
}
