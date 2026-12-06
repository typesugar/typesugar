---
"@typesugar/type-system": minor
---

**Breaking:** removes `declareSubtyping`, `isSubtype`, `getSubtypingDeclaration`, `getAllSubtypingDeclarations`, the `SubtypingDeclaration` type, `REFINEMENT_PREDICATES` and the `RefinementPredicate` type. Each built-in refined type (`Positive`, `Port`, `NonEmpty`, `Vec<T, N>`, `MaxLength<T, N>`, ...) now states its predicate, widening and decidability as `@refinement`, `@widens` and `@decidable` JSDoc tags on its own declaration, which the `@typesugar/contracts` prover reads through the type checker. `widen`/`widenTo` are unchanged. `MaxLength`/`MinLength` gain prover facts for a literal bound.
