---
"@typesugar/contracts": minor
"@typesugar/type-system": minor
---

Contracts prover: five cases where a runtime check was removed although it could fail (`contracts.proveAtCompileTime` only).

- **Breaking:** a refinement of an array or object gives the prover no facts, because the value can change after it was refined: `xs.pop()` on a `NonEmptyArray` left `xs.length > 0` "proven". Conditions on `NonEmptyArray`, `MaxLength` and `MinLength` parameters are checked at runtime again, and those types are now `@decidable runtime`. `Vec` is frozen and keeps its facts; a type of your own whose constructors freeze its values can say so with the new `@frozen` tag.
- **Breaking:** a `@refinement` predicate may name only `$`, `${N}` and standard globals. `$ <= MAX` used to be compared with whatever the caller's file called `MAX`; such a predicate is now reported and gives no facts.
- A parameter that can be `undefined` or `null` (optional, or any parameter without `strictNullChecks`) gives no facts, nor does one that the body redeclares with `var`.
- A literal too big for a double (`1e999`) bounds nothing, `v == 5` no longer proves `v === 5`, and `TRUE` is an identifier, not `true`.
