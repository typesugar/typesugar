---
"@typesugar/std": patch
---

`match(value).case(…)` tests patterns it used to accept without testing, so some matches now take a different, correct arm:

- A regex inside another pattern (`{ name: /^a/ }`, `[/^a/]`, `Some(/^a/)`) matched any value. In `.or()` it matched any
  value, or was skipped when another alternative was a literal.
- `[...init, last]` read its elements from the start of the array. `[a, ...[b, c]]` left `b` and `c` unbound, and
  `[a, b, ...[]]` didn't check the length.
- A hand-written `Destructure` extractor with several arguments (`Email("admin", d)`) didn't test them. With one argument it
  read the result before testing it, which could throw. Inside another pattern or in `.or()` it wasn't called at all.

A rest that can't be matched (`[...a, ...b]`, `[a, ...Array(b)]`, `{ a, ...{ b } }`) and an unsupported pattern in `.or()`
or `.as()` are now errors.

Three other fixes:

- The last arm can bind a name that the matched expression or an earlier arm uses. `match(find(x)).case(None).then("none").case(Some(x)).then(x)`
  threw a `ReferenceError`.
- In watch mode, `match` reports a variant added in another file. It kept using the types of the first build.
- A union with no property that names each variant (`{ type: "down" | "up" } | { type: "click" }`, or two variants with the
  same tag) needs no `.else()` when the arms cover every member. This holds for `match: switch` too.
