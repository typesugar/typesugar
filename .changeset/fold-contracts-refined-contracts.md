---
"@typesugar/contracts": minor
---

New subpath `@typesugar/contracts/refined`, taking over from `@typesugar/contracts-refined` with the same export names: `widen`, `widenTo`, the `Vec` helpers (`VecConstructors`, `isVec`, `VEC_PREDICATE_PATTERN`, `extractVecLength`, `generateVecPredicate`, and the types `Vec`, `VecBrand`, `Add`, `Sub`, `Min`), `TSDecidability` and `TSProofStrategy` (re-exported from `@typesugar/type-system`), and the prover's `TypeFact`, `Decidability` and `ProofStrategy` types. The refined types showcase moved to `examples/refined-showcase.ts`.
