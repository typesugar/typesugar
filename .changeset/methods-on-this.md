---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/typeclass": patch
---

`this.show()` in a class runs an `/** @impl */` constant for the class, as `x.show()` does outside it. Before, only a `@derive` was found there, and with a constant it was TS2339.

- `User.show(x)`, on a class whose instance is a constant, is no longer TS2339. It ran before.
- A method call that nothing gives has its TS2339 also where the type has the tag of a `@derive` and no companion, as in a `declare namespace`. It passed, and failed when it ran.
- Removed, because nothing used them: `getTypeclassesForMethod` and the type `SyntaxEntry` (`@typesugar/macros`, `@typesugar/typeclass`), and `isMethodSyntaxActivated` of the resolution scope (`@typesugar/core`).
