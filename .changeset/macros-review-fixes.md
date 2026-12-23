---
"@typesugar/macros": patch
---

- `/** @cfgAttr("debug") */` works on functions, classes, interfaces and type aliases. It was
  rejected with "expects exactly one argument". On a variable or an overloaded function it is
  reported.
- A line break in a `staticAssert` message no longer ends the comment the assertion becomes, so
  the rest of the message can't turn into code.
- `quote` and its variants print a spliced node against the file it came from. A string or number
  from another file was replaced by unrelated text of the current one.
- A spliced union, function type or other compound type, and a negative number, keep their
  grouping: `` quoteType(ctx)`${union}[]` `` is an array of the union.
- `config.when()` accepts a condition in backticks, as `cfg()` does, and its
  argument errors use `cfg()`'s wording.
