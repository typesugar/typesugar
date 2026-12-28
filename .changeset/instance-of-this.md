---
"@typesugar/macros": minor
"@typesugar/transformer": minor
---

An `= implicit()` parameter, or a `summon`, for the type `this` in a class takes the instance of the class: `loud(this)` runs your `/** @impl */ const showMoney: Show<Money>`, or what `@derive(Show)` made. It got a second one, derived in place, which called the value `this`: `this(n = 1)`. Where that changes what runs, TS9054 says so.
