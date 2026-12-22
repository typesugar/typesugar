---
"@typesugar/testing": patch
---

`assert` no longer breaks valid conditions, and its failures are easier to read.

- `assert(obj.method!())` and `assert((obj.method)())` keep `this`. `assert(#x in obj)` compiles. An assertion that contains `yield` compiles; its message has no diagram, and a warning says so.
- `assert(xs.unique()[0] === 1)`, where `unique` is an extension method, compiles.
- A failed `assert` is reported at its own line in Vitest and in stack traces.
- The diagram shows `NaN`, `Infinity`, `Map`, `Set`, `Error`, class instances and cycles, cuts long values, and gives each line of a multi-line condition its own rows.
- Default functions passed to `mock<T>()` run with the mock as `this`. `@mock` works on generic interfaces.
- `forAll` is an ordinary function; calls are no longer expanded.
