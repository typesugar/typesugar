---
"@typesugar/core": minor
"@typesugar/macros": minor
---

**Some `staticAssert` conditions that used to compile now fail with TS9219, and some `comptime(expr)` calls with TS9209.** These are expressions whose value typesugar can't work out. It used to skip the parts it didn't understand and carry on, so an assertion could pass on a false condition.

A `const` object or array now counts as known only while nothing in its file can change it. Reading members, looping over it, `map` and spreading it are fine. Passing it to a function, returning it, or putting it in a `Map` isn't, and the error names the line. If that line leaves the value alone, declare the constant `as const`, or write `comptime(() => [...] as const)` when `comptime` gives its value.

These now give the value JavaScript gives:

- object literals with spreads, shorthand properties, and numeric or computed keys: `comptime({ ...defaults, port: 8080 })` no longer drops the fields of `defaults`;
- arrow functions with `if`, nested blocks, default and rest parameters;
- `includes`, `startsWith` and `endsWith` with a second argument, `[null].includes(null)`, and a local variable named `Math`.

`ctx.evaluate` returns an error for everything else, such as loops, assignments, functions that declare a `var`, and calls that throw. An object with a member it can't work out (a method, an accessor, a call) still gives the values of the others. `ctx.isComptime` is now false for the expressions `ctx.evaluate` never has a value for, such as BigInt and regular-expression literals.
