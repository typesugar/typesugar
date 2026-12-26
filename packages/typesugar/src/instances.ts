/**
 * `@typesugar/std`'s typeclasses and their instances, for projects that installed `typesugar` only.
 *
 * With pnpm such a project can't import `@typesugar/std`. The transformer then finds std's instances
 * through this module, and the code it writes imports them from here (PEP-073). There is no need to
 * import it yourself: `summon<Eq<Date>>()` and a derived field find what is in it.
 *
 * Any package that re-exports typeclasses can have such an entry. Its main type file has to mention
 * it (`export type {} from "./instances.js"`), so that it is part of the user's program.
 *
 * @module
 */
export * from "@typesugar/std/typeclasses";
