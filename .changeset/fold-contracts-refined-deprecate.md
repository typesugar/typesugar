---
"@typesugar/contracts-refined": patch
---

**Deprecated:** import from `@typesugar/contracts/refined` instead. The package now only re-exports that module, with the same names. Removed: `propagateRefinement`, `getRefinementFromCall`, `hasRefinementFromCall` and `clearRefinementPropagation`, a run-time table that nothing read (the prover takes refinement facts from the refined types' declarations at build time).
