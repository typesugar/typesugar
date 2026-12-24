---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/contracts": minor
"@typesugar/typeclass": minor
---

Names that have a newer one are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them, imports included:

| Retired                                         | Write                                                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `let:` and `all:` blocks                        | `seq:` and `par:`                                                                                              |
| `includeText(…)`                                | `includeStr(…)`                                                                                                |
| `@instance`                                     | `/** @impl … */`                                                                                               |
| `@deriving`                                     | `/** @derive(…) */`                                                                                            |
| `registerExtension(…)`, `registerExtensions(…)` | `/** @extension */` on the declaration                                                                         |
| `"use extension"`                               | nothing: it has no effect                                                                                      |
| `@contract`                                     | nothing: the `requires:` and `ensures:` blocks are enough in a file that imports `@typesugar/contracts/syntax` |

An import from a file that doesn't export the new name of a label is left for you.

`typesugar check` and `build` end with the number of retired forms. A build that fails on warnings needs the rewrite first.

A macro of your own can retire a name: set `renamedTo` on it, or `retiredLabels` on a labeled block macro. `@typesugar/typeclass` now exports `impl`.
