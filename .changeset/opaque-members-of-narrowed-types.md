---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
---

Methods of an `@opaque` type are rewritten on a narrowed or branded value. `if (isSome(o)) o.map(f)` compiled to a call of a method that doesn't exist at run time, because `isSome` narrows `o` to `Option<A> & { __some: true }`. `Option<A> & Brand`, `T extends Option<A>` and `Option<A> | Option<B>` had the same fault, and on an intersection so did an accessor (`b.value`) and a generic extension method.

Still left as written, and reported as TS9228 by `typesugar check --check=expanded`: a member that another part of the type declares too, a union with a type that isn't `@opaque`, and a method call after a `?.` on one of these types.
