---
"@typesugar/std": patch
---

With `noUncheckedIndexedAccess` on, a variable in an array pattern of `match()` has the array's own element type: `match(xs).case([x, ...rest]).then(x)` gave `number | undefined` for a `number[]`. So has one in a `match: switch` pattern that tests the length, such as `{ xs: [x, ...[]] }`.
