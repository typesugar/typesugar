---
"@typesugar/contracts-refined": minor
---

**Breaking:** `propagateRefinement`, `getRefinementFromCall`, `hasRefinementFromCall`, `clearRefinementPropagation` and `callSatisfiesRefinement` take the function value instead of its name, and `getAllPropagatedRefinements()` returns `[function, brand]` pairs. Two modules' same-named functions no longer share an entry.
