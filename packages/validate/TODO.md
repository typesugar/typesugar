# TODO

## Roadmap

### Refined Type Integration

- [ ] [2026-02-21] Wire `generateValidationChecks` to recognize `Refined<Base, Brand>` types — when a field or parameter has a refined type, read the predicate from the refined type's declaration and emit `.is()` / `.refine()` checks instead of just checking the base type
- [ ] [2026-02-21] Read a refined type's predicate from its declaration (the `@refinement` tag, via `resolveRefinement` in `@typesugar/contracts/macros`) so the macro knows it at compile time
- [ ] [2026-02-21] `@validate` attribute macro — decorator on functions that auto-generates validation for all parameters based on their types (including refined types), as a cross-cutting concern
- [ ] [2026-02-21] Compose with `@typesugar/contracts` — when both `@validate` and `@contract` are on the same function, `@validate` should check structural shape and refinements, while `@contract` handles semantic pre/postconditions; avoid duplicating checks
