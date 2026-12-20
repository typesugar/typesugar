---
"@typesugar/type-system": minor
---

**Breaking:** runtime effect annotations are keyed by the function value instead of its name: `registerPure(fn)`, `registerEffect(fn, effects)`, `checkEffectCall(callerFn, calleeFn)`, and the new `getEffectAnnotation(fn)` replace the name-keyed `effectRegistry`, which is removed. Two modules' same-named functions no longer share an annotation. The `@pure` / `@effect` macros are unchanged (they already resolve callees through the checker).
