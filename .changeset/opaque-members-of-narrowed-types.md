---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
---

Methods of an `@opaque` type are rewritten when the value's type is a union, an intersection or a type parameter. `if (isSome(o)) o.map(f)` compiled to a call of a method that doesn't exist at run time, because `isSome` narrows `o` to `Option<A> & { __some: true }`. A branded `Option<A> & Brand`, a `T extends Option<A>` and an `Option<A> | Option<B>` had the same fault, and so did an accessor (`b.value`) and a generic extension method on a branded value. A method that two `@opaque` types both declare is still left as written, and reported as TS9228 by `typesugar check --check=expanded`.
