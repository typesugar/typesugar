---
"@typesugar/contracts-refined": minor
---

**Breaking:** the package no longer registers anything on import, and is no longer a macro package (`typesugar.macros` removed); the prover reads refined types' facts from their declarations. Removed: `registerRefinementPredicate`, `getRegisteredPredicates`, `hasRefinementPredicate`, the validation-rule API (`registerValidationRule`, `getValidationRule`, `hasValidationRule`, `validateRefined`, `registerValidationBridge`; use the refinement's own `Positive.is(x)` / `.safe(x)`), `callSatisfiesRefinement` (widening facts exist only at build time), and the re-exports of the removed `@typesugar/contracts` and `@typesugar/type-system` registry functions. `import "@typesugar/contracts-refined"` is no longer needed for proofs.
