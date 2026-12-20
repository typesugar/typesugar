---
"@typesugar/macros": minor
"@typesugar/derive": minor
"@typesugar/std": patch
---

Derivation and typeclass companions no longer go through tables keyed by a bare type or typeclass name (PEP-060 item 6). A derived instance reads its type's fields from that type's declaration, so a same-named type in another module that derives `Generic` no longer changes the fields it compares, and transform order no longer matters. A `@typeclass` companion (`Eq.number`) now carries the instances declared in its own file, found by type identity (aliases included), instead of a `globalThis.__typesugar_companions` table filled by name at run time. Two modules that each declare a typeclass `Eq` keep separate companions.

**Breaking:** removed from `@typesugar/macros` (and the `@typesugar/derive` re-exports):

- `registerGeneric`, `getGeneric`, `registerGenericMeta`, `getGenericMeta` and `canDeriveViaGeneric`. `deriveShowViaGeneric(generic, typeName, fieldShows, fieldNames)` and `deriveEqViaGeneric(generic, fieldEqs, fieldNames?)` now take the `Generic` instance itself (for example the `genericPoint` that `@derive(Generic)` generates) as their first argument.
- `registerInstanceWithMeta`. Declare the instance as `export const eqX: Eq<X> = ...` in the file that declares the `@typeclass`, and the companion picks it up.
- `kindParamRegistry` and `KindParamInfo`, which nothing read.
- The coverage module: `registerPrimitive`, `hasPrimitive`, `getPrimitivesFor`, `checkCoverage`, `validateCoverageOrError`, `configureCoverage`, `getCoverageConfig` and their types. The pipeline never called it; derivation checks field instances itself.
