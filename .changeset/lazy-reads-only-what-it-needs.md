---
"@typesugar/fusion": minor
---

**Breaking:** a `lazy()` pipeline reads and calls less than before, so code that relied on the extra reads or calls changes:

- `flatMap` reads its inner iterable as the items are used. `lazy([1]).flatMap(naturals).take(3)` stops after three items; it used to read the whole iterable first, and never returned for an endless one.
- `take(0)`, or a negative or `NaN` count, reads nothing. It used to read one item and run the steps before it.
- `zip` closes the other iterable when the pipeline stops first, so a generator's `finally` block runs.
- Callbacks get no `this`. They used to get the pipeline's internal step object.
