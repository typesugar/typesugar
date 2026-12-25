---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/testing": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
---

**A type with a `Set`, a `Map` or a `Record` in it derives `Eq` and `Clone` with nothing to declare.** An instance can be written once for every `Set<A>`, as a function with the `@impl` tag. typesugar builds the one a type needs, at any depth: for `Eq<Map<string, Set<Money>>>` it is `eqMap(eqString, eqSet(Money.Eq))`. It also works for `summon` and `= implicit()`. `@typesugar/std` has the functions for its containers, and now for `ReadonlySet`, `ReadonlyMap`, readonly arrays and pairs too, with `cloneSet`, `cloneMap` and `cloneRecord`. Where an instance inside is missing, TS9001 and TS9106 show the way to it. A tag on a function that can't be an instance is TS9012, which says why.

**Nothing is used without a tag.** A constant with only an annotation, `const eqItem: Eq<Item> = …`, is no longer an instance for `summon`, `= implicit()`, a derive, an operator, do-notation or `match`. Pass it by hand and it needs none. `@derive` and `derived<…>()` need none either.

**Which instance is used is one rule for `summon`, `= implicit()` and the fields of a derive:** the best match for the type, then the nearest: the file's own, one imported by name (a default import too), one that came with another import, and last the typeclass's own package. Two that are equal in both are TS9052. TS9053 warns where an import made for something else decides.

- An instance for a wider type serves a narrower one everywhere: `Eq<number>` serves an enum of numbers, and `Clone<number>` now does too.
- A derived `Clone` no longer copies a field with the instance of a type that is only similar, which could lose fields.
- A project that can import only `typesugar` finds std's instances through `typesugar/instances`. Any package that re-exports typeclasses can have such an entry.
- `eqSet` and `eqMap` are faster: about five times on three equal elements.
- For macro authors: `ctx.declareOnce(container, key, label, declare)` puts one declaration at the start of a block or file, which several expansions share.
