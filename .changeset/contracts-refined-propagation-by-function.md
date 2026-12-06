---
"@typesugar/contracts-refined": minor
---

**Breaking:** `propagateRefinement`, `getRefinementFromCall`, `hasRefinementFromCall`, `clearRefinementPropagation` and `callSatisfiesRefinement` take the function value instead of its name, and `getAllPropagatedRefinements()` is removed: entries are held in a `WeakMap` keyed by the function, which cannot be enumerated. Two modules' same-named functions no longer share an entry.
