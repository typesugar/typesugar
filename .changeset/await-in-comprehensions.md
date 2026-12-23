---
"@typesugar/std": patch
---

An `await` or a `yield` in a part of a `let:` or `par:` block that runs in a callback is now an error at the keyword, which says what to write instead. It used to compile to code that doesn't parse: `y << await load(x)` after the first bind became `flatMap((x) => (await load(x)).map(…))`. Over promises, bind the promise (`y << load(x)`); otherwise, await before the block. An `await` outside the callbacks, such as in the first bind of `let:` or the binds of `par:` over promises or arrays, works as before.
