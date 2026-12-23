---
"@typesugar/type-system": minor
"@typesugar/contracts": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/core": minor
---

A refined value comes from a check, and a removed contract check names what it trusts (PEP-069 Wave 2).

- **Breaking:** a cast to a refined type (`5 as Positive`, `JSON.parse(s) as Config` where `Config` has a refined property) is a compile error, unless the value's own type already says that the part is refined. So is `any` where a refined type is expected (`const rows: Row[] = JSON.parse(s)` too, up to three levels deep), `++`/`--` on a refined variable, and a write through a cast (`(p as number) = -5`). Use the refinement's `.refine()`, `.from()`, `.safe()` or `.is()`.
- New `unsafeRefine<T>(value)` in `@typesugar/type-system`, for a value you know is right. It compiles to the value.
- **Breaking:** `widen` and `widenTo` are errors unless the source type's `@widens` tags reach the target. `widen<Positive>(Negative.refine(-5))` used to compile, and the prover then removed a check that failed. Passing `widen` as a value is an error.
- `typesugar check --contracts-report` (`=json` for CI) lists every contract check the prover removed, with the facts, custom rules and plugins its proof used, and every place that makes a refined value unchecked.
- `ProofResult` has `trusts`, and `TypeFact` has `source`.
- `@typesugar/core` exports `registerFileCheck`, for a package's check over whole files, and `refinedBrandOf`, `ImportedUses` and the report's record functions.
