---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/core": patch
---

A function or method whose body uses syntax typesugar rewrites is called instead of being inlined, specialized or copied into a `forward()` wrapper. That covers a labeled block (`requires:`), a macro call (under any name it is imported by), an extension method, a method of an `@opaque` or `@adt` type such as `Option`, an operator that has an instance, and, in an instance method or advice, a call that leaves out its `= implicit()` argument. The copy kept that syntax as written, so `codec.enc(-5)` skipped its `requires: { n > 0; }`, `p === q` compared references instead of using the `Eq` instance, and extension methods and `Option`'s `map` threw. A skipped specialization is reported as TS9602.
