---
"@typesugar/core": minor
"@typesugar/macros": minor
---

**Some `staticAssert` conditions that used to compile now fail with TS9219, some `comptime(expr)` calls with TS9209, and some paths given to `includeStr` and its siblings with TS9205.** These are expressions whose value typesugar can't work out. It used to skip the parts it didn't understand and carry on, so an assertion could pass on a false condition.

A `const` object or array of the file is now known only while every use of it reads a primitive from it (`config.port`), asks an array a question (`includes`), prints it with `console`, or is a type or an export. If it holds only primitives, looping over it, spreading it and methods such as `map` are fine too. Passing it to a function, returning it or giving it a second name isn't, and the error names the line. If that line leaves the value alone, declare the constant `as const`. An assignment to it, or a call such as `push` on it, makes it unknown even then.

When `comptime(expr)` can't work out an expression that uses the file's own names, it reports why. It used to run the expression apart from the file, where a global could answer for a constant of the same name. A recursive helper that takes too long is an error instead of a build that hangs.

These now give the value JavaScript gives:

- object literals with spreads, shorthand properties, and numeric or computed keys: `comptime({ ...defaults, port: 8080 })` no longer drops the fields of `defaults`, and `comptime({ "content-type": 1 })` prints a key that parses;
- arrow functions with `if`, nested blocks, default and rest parameters;
- `includes`, `startsWith` and `endsWith` with a second argument, `[null].includes(null)`, and a local variable named `Math`.

`ctx.evaluate` returns an error for everything else, such as loops, assignments, functions that declare a `var`, and calls that throw. An object with a member it can't work out (a method, an accessor, a call) still gives the values of the others. `ctx.isComptime` is now false for BigInt and regular-expression literals and for assignments, which `ctx.evaluate` never has a value for.
