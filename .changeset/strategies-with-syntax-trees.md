---
"@typesugar/macros": minor
---

**A derivation strategy can return a syntax tree**, where it had to return code as text. `deriveProduct` and `deriveSum` get one more argument for it: the type, and a function that writes it. Text works as before, and typesugar's own strategies still return it, but use a syntax tree for a new one.

**Breaking: `resolveFieldInstance` is gone. Use `writeFieldInstance`**, which gives the expression for a field's instance: the one that `summon` finds, also when it is generic. With `makeFrom` the strategy says what to make one from for a type that has none, as sql does for `Money | null`. If none fits, it throws, and the derive reports the field.

`functionProperties` gives the fields that hold functions. The metadata that a strategy gets leaves them out.
