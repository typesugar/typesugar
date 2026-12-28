---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
---

**Messages name an instance that is there for a typeclass that extends the one you asked for.** With a `Monoid<P>` of your own, `summon<Semigroup<P>>()` still derives a second instance from the fields of `P`, but TS9009 now names yours and gives the line that has it used: `/** @impl */ const semigroupP: Semigroup<P> = maxP;`. TS9001 and TS9106 do the same. `typesugar fix` leaves the choice to you there.

**The lines that messages say to declare use the names that your file has.** If it doesn't import the typeclass, the line starts with the import: `import type { Eq } from "typesugar" and declare: …`. If the instance is further down, it says below what the line goes. This holds for TS9052, TS9053 and TS9054 too.

**New warning [TS9805](https://typesugar.org/errors/TS9805): an operator stays JavaScript's, and the type has only such an instance.** With an `Ord<Version>` and no `Eq<Version>`, `v <= w` used the `Ord`, and `v === w` compared references without a word. If that is meant, write `Object.is(v, w)`.

**`Group` extends `Monoid`,** as its documentation said. So `extend(5).combine(3)` is 8 in a file that imports from `@typesugar/std`, not an error between three equal instances.
