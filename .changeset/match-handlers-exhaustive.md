---
"@typesugar/std": minor
"@typesugar/core": patch
---

`match(value, { variant: handler })` reports a variant or case with no handler as TS9226. It used to compile and throw at
run time. Add the missing handler, or a `_` handler for the rest. `null` and `undefined` count as cases. A value with no
list of cases (a `string`, a `number`, `any`, a type parameter with no constraint, a mix of objects and primitives) is
still not checked; the other two forms ask for a fallback there.

It also picks the discriminant as the runtime `match` does: per value, the first property whose value has a handler. For
`{ kind: "msg"; type: "a" | "b" }`, handlers `a` and `b` used to be compared with `kind`, and every value threw. With a `_`
handler the first property still decides, and a warning says to pass the discriminant as the third argument. That argument
can now be a constant, and a literal that contains `|` can be a handler key.

The runtime `match` calls `_` for an object with no discriminant, and the `undefined` or `null` handler for one whose
discriminant is missing or null. Both used to throw.

In an editor and under plain `tsc`, the call has the type its handlers return (it was `unknown` without a `_` handler).
Handlers are typed for nullable values, optional and numeric tags, `"a|b"` keys and booleans, and by the third argument's
variants. A union with no `kind` no longer needs the third argument; its handlers' parameters are `any`.
