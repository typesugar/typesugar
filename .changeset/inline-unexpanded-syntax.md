---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/core": patch
---

A function or method whose body uses syntax typesugar rewrites is called instead of being inlined or specialized: a labeled block (`requires:`), a macro call, an extension method, or a method of an `@opaque` or `@adt` type such as `Option`. The copy kept that syntax as written, so `codec.enc(-5)` skipped its `requires: { n > 0; }`, and a function with an `= implicit()` parameter lost its contracts, or threw on an extension method or on `Option`'s `map`. The skipped specialization is reported as TS9602.
