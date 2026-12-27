---
"@typesugar/std": patch
"@typesugar/macros": patch
---

Do-notation whose binds hold different types passes `typesugar check` and `typesugar build`, which reported errors in correct programs:

- `par:` with two or more binds over a type with its own `.map` and `.ap` was TS7006, "Parameter 'b' implicitly has an 'any' type". Without `strict`, `b` was `any`, and a wrong use of it was not reported.
- `par:` over arrays or iterables, such as `par: { n << [1, 2]; s << ["a"]; }`, was TS2769. The output is now `as.flatMap((n) => bs.map((s) => …))`, where it was a `reduce`.
- In a parallel group inside `seq:`, each name had the type of all of them together, such as `string | number`.
- `seq:` over an `Iterable` or `AsyncIterable` gave each name the type `unknown`.

`seq:` and `par:` also call an instance that its module exports under another name (`export { box as boxFlatMap }`), as the default, or in a namespace. The output used the name it is declared under, which the file didn't have.

A second bind that calls a generic function with a name the block bound (`c << Box.of(x)`), or that binds a stored comprehension, is still TS7006. State its type: `c << (Box.of(x) as Box<number>)`, or `c << (<Box<number>>stored)` for a name, as TypeScript can't parse `<< (stored as Box<number>)`. The error for a bind whose type isn't known suggests the form that parses.
