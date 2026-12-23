---
"@typesugar/contracts": minor
"@typesugar/core": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
---

A call that breaks a function's `requires:` is a compile error (PEP-069 Wave 6).

- With `proveAtCompileTime`, `clamp(level, 100, 0)` is TS9901 when `clamp` requires `lo <= hi`. The message gives the condition, the arguments and the facts that show it is false. Nothing is said of a call that may be right.
- `// @ts-expect-error` on the line above accepts a call that is meant to fail. `typesugar build`, `check` and `watch` and the editor don't report that comment as unused; plain `tsc` does.
- `contracts.warnOnUnprovenCallSite: "warn"` also warns about each call that is not proven to meet a `requires:` (TS9902).
- An exported function with a `requires:` gets `@contractRequires` tags in its `.d.ts`, so this works across packages too.
- `typesugar check --contracts-report` counts, for each `requires:`, the calls proven to meet it, those not known, and those that break it.
