---
"@typesugar/std": patch
"@typesugar/macros": patch
"@typesugar/core": patch
"@typesugar/transformer-core": patch
---

Do-notation whose binds hold different types passes `typesugar check` and `typesugar build`, which reported errors in correct programs:

- `par:` with two or more binds over a type with its own `.map` and `.ap` was TS7006, "Parameter 'b' implicitly has an 'any' type". Without `strict`, `b` was `any`, and a wrong use of it was not reported.
- `par:` over arrays or iterables, such as `par: { n << [1, 2]; s << ["a"]; }`, was TS2769. The output is now `as.flatMap((n) => bs.map((s) => …))`, where it was a `reduce`. Like `seq:`, it reads the array of a later bind again for each item of the ones before it, so a `yield:` that adds to that array sees what it added.
- In a parallel group inside `seq:`, each name had the type of all of them together, such as `string | number`.
- `seq:` over an `Iterable` or `AsyncIterable` gave each name the type `unknown`.

A name that an enclosing block binds is no longer taken for an outer variable of that name. In `seq: { t << load(); u << (seq: { v << t.inner; } yield: v); }`, the inner block called the instance for the type of the outer `t.inner`, when there was one. It now goes by what `t` is bound with, so `v << t` works too. Where that can't be told, the output is as it was, with a warning. Where the inner value's own type has no instance, such as a subclass of `Promise`, the block is now the error TS9225, as it already was without the outer variable: declare the value as the type that has one.

The same goes for `= implicit()`: `show(t)` in `seq: { t << users; }` took the instance for the type of an outer `t`, and `check` passed when TypeScript accepts one type for the other. It now takes the one for the type of the bound `t`, or, where that can't be told, the same as before with a warning. Where the bound value's own type has no instance, the call is the error TS9001: an `Admin` with only a `Show<User>` in scope, as for any variable of that type. Such a call gets no specialized copy where the copy would have the outer variable's type.

A `readonly T[]` is an array in `seq:` and `par:`, and gets the instance that a mutable array gets. It was TS9225 in `seq:`, and TS2339 in `par:` with two or more binds. Where a `FlatMap` or `ParCombine` for `ReadonlyArray` is in scope, readonly arrays never use the ones for `Array`, so declare both if you use both blocks. Two results of `par:` change, both to what a mutable array gives:

- With one bind, it called `.map` on the readonly array. It now uses your own `ParCombine<Array>`, if you have one: declare its parameters `readonly`, or the call is a type error.
- If you added an `ap` method to `Array`, `par:` over readonly arrays called it. It now gives the cartesian product.

Of a type with two type arguments, such as `Result<A, E>`, a bound name now has the type that the value's own `map` passes. In a function with a `Show<A>` and a `Show<E>` parameter, `= implicit()` takes `Show<A>` for it, where it took neither.

`seq:` and `par:` also call an instance that its module exports under another name (`export { box as boxFlatMap }`), as the default, or in a namespace. The output used the name it is declared under, which the file didn't have.

A second bind of `par:` is still TS7006 where its type can't be told or written: when it calls a generic function with a name that an enclosing block binds (`c << Box.of(x)`), or is itself a comprehension, inline or stored in a variable. State its type: `c << (Box.of(x) as Box<number>)`, or `c << (<Box<number>>stored)` for a name, as TypeScript can't parse `<< (stored as Box<number>)`. The error for a bind whose type isn't known suggests a form that parses.
