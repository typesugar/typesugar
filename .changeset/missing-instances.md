---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
"@typesugar/fp": minor
"@typesugar/math": minor
"@typesugar/effect": minor
"@typesugar/sql": minor
---

**"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

**More places where `implicit()` would throw are errors:**

- TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
- TS9017: `undefined` passed for such a parameter. This was TS9999.
- TS9018: the function used as a value of a type without the parameter, as in `const make: (pool: Pool) => Transactor = Transactor.fromPool`. This passed the check and threw when it was called. Write `(pool) => Transactor.fromPool(pool)`. A class with such a constructor, as in `make(HashSet<number>)`, is reported too.

**fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

**math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.
