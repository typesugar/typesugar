---
"@typesugar/fusion": minor
---

**Breaking:** a `lazy()` pipeline reads its iterables as it needs the items and closes them when it stops, as `for...of` does. What changes:

- `flatMap` reads its inner iterable as the items are used; it used to copy the whole iterable first.
  - `lazy([1]).flatMap(naturals).take(3)` stops after three items, where an endless iterable never returned.
  - Items a later callback appends to the inner array are visited.
  - When the inner iterable throws, the items before the error have already been passed on, and `first()` or `find()` may return before reaching it.
- `zip` closes the other iterable when the pipeline ends, so a generator's `finally` block runs. A generator object passed to `zip` can't be used again afterwards: a second pipeline over it gives no items, where it used to carry on. Pass an array, or an object that starts a new iterator each time.
- `take(0)`, or a negative or `NaN` count, reads nothing. It used to read, and run the steps before it, until one item reached it.
- Callbacks get no `this`. They used to get the pipeline's internal step object.
- Each step is a nested call, so a chain of thousands of steps, built in a loop, can overflow the stack.
