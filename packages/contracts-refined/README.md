# @typesugar/contracts-refined

> **Deprecated.** Import from [`@typesugar/contracts/refined`](https://typesugar.org/guides/contracts-refined) instead. This package only re-exports that module and gets no new features.

## Migrating

```diff
- import { widen, VecConstructors, isVec } from "@typesugar/contracts-refined";
+ import { widen, VecConstructors, isVec } from "@typesugar/contracts/refined";
```

Every export keeps its name. `widen`, `widenTo` and the `Vec` helpers are also exported by `@typesugar/type-system` (there `VecConstructors` is `Vec`).

The return-refinement functions (`propagateRefinement`, `getRefinementFromCall`, `hasRefinementFromCall`, `clearRefinementPropagation`) were removed: nothing read them, and the prover cannot see a table filled at run time.

The contracts prover needs no import for refined types: a refined type states its facts as JSDoc tags on its own declaration (`@refinement`, `@widens`, `@decidable`). See the [Refined Contracts guide](https://typesugar.org/guides/contracts-refined).
