---
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/core": patch
---

- `seq:` and `par:` choose the instance by the declaration of the bind's type when a name would choose one for another type. With two libraries' `Option` in one file, each gets its own instance, and a bind typed `None<never>` gets the one for `Option`.
- `@impl Functor<LookupF>` takes a type function that isn't named after its data type, such as `interface LookupF { __kind__: unknown; _: Option<this["__kind__"]> }`. It was TS9305.
- The help of TS9225 names `@typesugar/effect/syntax/do` for Effect's `Option` and `Either`, where it named `@typesugar/fp`.
