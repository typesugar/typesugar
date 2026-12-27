---
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/core": patch
---

- `seq:` and `par:` pass over an instance that has the name of the bind's type but is for another type. With two libraries' `Option` in one file, each gets its own instance, also in a parallel group inside `seq:`. An instance for a type function serves each member of the type it makes, so a bind typed `None<never>` gets the one for `Option`.
- `@impl Functor<LookupF>` takes a type function that isn't named after its data type, such as `interface LookupF { __kind__: unknown; _: Option<this["__kind__"]> }`. It was TS9305.
- The help of TS9225 names `@typesugar/effect/syntax/do` for Effect's `Option` and `Either`, where it named `@typesugar/fp`. It names a module only when that has an instance for the bind's type.
- `par:`, and a parallel group in `seq:`, report TS9225 when nothing in scope combines the binds and their type doesn't have the methods `map` and `ap`. They wrote calls of `.map` and `.ap` that failed when the program ran.
- `@do-instance-module` reads a scoped package's name, such as `@typesugar/fp`. The tag did nothing with one. It counts for the instance that it is on, and no longer for others of the same type.
- `pow` no longer computes a square it doesn't use, the largest number it made.
- An instance that `seq:` or `par:` calls by name, and that its module doesn't export, is an error. The name was left undefined, or taken from `@typesugar/fp` when the type was called `Option`, `Either`, `List` or `IO`.
