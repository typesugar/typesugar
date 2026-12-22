---
"@typesugar/std": minor
"@typesugar/core": patch
---

`match(value, { variant: handler })` reports a variant or case with no handler as TS9226. It used to compile and throw at
run time. Add the missing handler, or a `_` handler for the rest. `null` and `undefined` count as cases. A value with no
list of cases (a `string`, a `number`, `any`, a type parameter, a mix of objects and primitives) is still not checked;
the other two forms ask for a fallback there.

It also picks the discriminant the handlers name. For `{ kind: "msg"; type: "a" | "b" }`, handlers `a` and `b` used to be
compared with `kind`, and every value threw. With a `_` handler the first property still decides, as in the runtime
`match`, and a warning says to pass the discriminant as the third argument. That argument can now be a constant, and a
literal that contains `|` can be a handler key.
