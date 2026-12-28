---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/std": patch
---

An operator on a name that a `seq:` or `par:` block binds uses the typeclass instance for its type:

```ts
const same = seq: {
  a << findPoint(1);
  b << findPoint(1);
} yield: a === b; // now `Point.Eq.equals(a, b)`
```

It was JavaScript's own, without a word: `===` compared references, `<` was false, and `a + b` made a string. An outer
variable with the name of a bind no longer decides which instance is used.

So does an operator on what a `match` arm binds, on what a comprehension gives (`points[0] === p`), and on what a derived
constructor makes, if the other operand has a type. When neither has one, the new warning TS9238 says that the
operator is JavaScript's own, and how to state the type.
