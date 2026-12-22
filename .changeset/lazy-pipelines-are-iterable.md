---
"@typesugar/fusion": minor
---

A `lazy()` pipeline is an iterable, computed one item at a time. It works in `for...of` and spread, as the source of another pipeline, in `zip`, and as what a `flatMap` callback returns: `lazy([1, 2]).flatMap((n) => range(0, n))`.
