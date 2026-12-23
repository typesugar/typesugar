---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": minor
"@typesugar/std": minor
---

Any labeled-block macro can return a value (PEP-066 Wave 1). Define `expandExpression` instead of `expand` and the label works as a `const`/`let` initializer, after `return`, as an arrow body and after `export default`, as `let:` and `par:` already did: `const r = sum: { a; b; }`. Renamed labels now work in those positions too.

Fixes: `later(() => let: { ... } yield: f(x), 1000)` no longer loses the argument `1000`; a comprehension on a second declarator (`const a = f(), r = let: { ... }`), or on several, works; so does one in the arrow a `yield:` returns; `c ? () => par : { a: 1 }` is left alone; an operand (`let: { ... } + 1`) is an error (TS9229) instead of losing the `+ 1`; TS9223 also covers `yield: <expr>`; TS9223 no longer fires on `yield:` in a comment, string, property or nested function, and no longer suggests `return:`, which never parses.

For macro authors: `LabeledBlockMacro.expand` is optional, so code that calls it must check for it. Removed from `@typesugar/std/macros`: `findValueSlot` and `emitComprehensionResult`, which macros no longer need.
