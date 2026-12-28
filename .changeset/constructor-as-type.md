---
"@typesugar/macros": patch
---

`typesugar check` and the editor now report "'Circle' refers to a value, but is being used as a type here" (TS2749) when a constructor from `@derive(Destructure)` is written where a type goes (`let c: Circle`), in the file that derives it. Before, only `typesugar check --check=expanded` reported it.
