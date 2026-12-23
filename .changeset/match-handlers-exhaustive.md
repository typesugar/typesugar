---
"@typesugar/std": minor
"@typesugar/core": patch
---

`match(value, { variant: handler })` reports a variant or case with no handler as TS9226. It used to compile and throw at
run time. Add the missing handler, or a `_` handler for the rest. A value that can be `null` or `undefined` needs a
handler for it. A value with no list of cases (a `string`, a `number`, `any`, a type parameter, a mix of objects and
primitives) is still not checked; the other two forms ask for a fallback there.

It also picks the discriminant as the runtime `match` does: per value, the first of the property names it knows (`kind`,
`_tag`, `type` and ten more) whose value has a handler. For `{ kind: "msg"; type: "a" | "b" }`, handlers `a` and `b` used
to be compared with `kind`, and every value threw. Two things need the property's name as the third argument, and a
message says so: a discriminant with a name it doesn't know, which used to compile and throw for every value, and
`undefined` or `null` handlers for a missing or null discriminant. That argument can now be a constant, or `0` for the
first element of a tuple.

Where values can be matched on different properties, or the types don't show which one, the call is left to the runtime
`match` instead of being compiled to a conditional chain. The same goes for handlers that aren't functions written in
place or names of functions (`{ a: make("a") }`): all of them are evaluated, as in the runtime form.

The runtime `match` calls `_` for an object with no discriminant. It used to throw. It matches a function that carries a tag
(`Object.assign(() => {}, { kind: "a" })`) by the tag, not by the function's text. Where a compiled call finds no
handler for an object, it throws `MatchError` with the value, as it did for a string or a number.

In an editor and under plain `tsc`, the call has the type its handlers return (it was `unknown` without a `_` handler),
and each handler gets its variant, whichever of the known properties it is matched on. That includes nullable values,
numeric and boolean tags and `"a|b"` keys. A handler that names no value is an error.
