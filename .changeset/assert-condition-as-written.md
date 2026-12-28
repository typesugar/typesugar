---
"@typesugar/testing": patch
---

The condition of `assert` is type-checked as it is written. `assert(r.ok && r.value === "a")` and `assert(xs.some((x) => x === 2))` were errors in the check of the expanded code.
