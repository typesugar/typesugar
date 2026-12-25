---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/transformer": minor
"typesugar": minor
---

**An `/** @impl \*/`function is an instance for every type of its shape.** With std's`eqSet<A>(E: Eq<A>): Eq<Set<A>>`, `summon<Eq<Set<string>>>()`is`eqSet(eqString)`, at any depth: `Eq<Map<string, Set<Money>>>`finds`eqMap`, `eqString`, `eqSet`and`Money.Eq`. A function that can't work so is TS9012, which says why. Where an instance inside is missing, TS9001 shows the way to it.

**Nothing is used without a tag.** A constant with only an annotation, `const eqItem: Eq<Item> = …`, is no longer an instance for `summon`, `implicit()`, a derive, an operator or `match`. The error names it, and says to add `/** @impl */`. Pass it by hand and it needs none. `@derive` and `derived<…>()` need none either.

**Which instance is used is one rule for `summon`, `implicit()` and the fields of a derive:** the best match for the type, then the nearest: the file's own, one imported by name (a default import too), one that came with another import, and last the typeclass's own package. Two that are equal in both are TS9052. TS9053 warns where an import made for something else decides.

- An instance for a wider type serves a narrower one everywhere: `Eq<number>` serves an enum of numbers, and `Clone<number>` now does too.
- std has instances for `ReadonlySet`, `ReadonlyMap` and readonly arrays, and `cloneSet`, `cloneMap` and `cloneRecord`.
