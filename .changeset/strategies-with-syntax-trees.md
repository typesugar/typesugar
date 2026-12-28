---
"@typesugar/macros": minor
---

**A derivation strategy can return a syntax tree**, where it had to return code as text. `deriveProduct` gets a fourth argument for it, the type and a function that writes it.

**Breaking: `resolveFieldInstance` is gone. Use `instanceForField`**, which gives the expression for a field's instance: the one that `summon` finds, also when it is generic, or a second typeclass's where there is none. The strategy can say what to make one from for a type that has neither, as sql does for `Money | null`. If none fits, it throws, and the derive reports the field.
