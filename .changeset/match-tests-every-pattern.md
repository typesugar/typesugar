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

These are now errors: a rest that can't be matched (`[...a, ...b]`, `[a, ...Array(b)]`, `{ a, ...{ b } }`), an unsupported
pattern in `.or()` or `.as()`, and a literal, regex or extractor in `.as()`, which was ignored.

In `match: switch`, an unsupported part of a pattern (`case { a: 1 + 2 }`, `case { a, ...{ b } }`) is an error that names it. The first
stopped the whole file with "Unhandled SyntaxKind"; the second compiled to invalid JavaScript.

Other fixes:

- The last arm can bind a name that the matched expression or an earlier arm uses. `match(find(x)).case(None).then("none").case(Some(x)).then(x)`
  threw a `ReferenceError`. So did a variable named like the generated code's own (`_ext`, or `_o` in a match on `o`).
- When a tuple is matched with `[...init, last]`, `last` has the type of its last element. A tuple inside another pattern
  still gives `last` the type of any element.
- In watch mode, `match` reports a variant added in another file. It kept using the types of the first build.
- A union with no property that names each variant (`{ type: "down" | "up" } | { type: "click" }`, or two variants with the
  same tag) needs no `.else()` when the arms cover every member, and TS9226 names the tags that no arm covers. This holds
  for `match: switch` too.
- A variant that is a function (`(() => void) & { kind: "a" }`) reaches its arm. It went to `.else()` or threw `MatchError`.
- An arm that binds a field of type `T | undefined` matches when the field was never set. It threw, or the value took the
  last arm.
- A `null` or `undefined` arm is reached when the type doesn't show the null: without `strictNullChecks`, or for `xs[0]`.
  The value threw, or took the last arm before it.
- A tag or field name that isn't an identifier (`"x-k"`) works in an object pattern.
- A union whose variants have two tags needs no `.else()` when the arms cover either one. Two rests at different levels of a
  pattern (`{ n: { k: 1, ...inner }, ...outer }`) no longer declare the same name twice.
- `{ kind: null }` no longer counts as covering `null` itself.
