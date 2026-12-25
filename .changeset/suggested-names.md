---
"@typesugar/macros": patch
---

`typesugar check` and the editor now report "Cannot find name 'Circle'" when a constructor from `@derive(Destructure)` is written where a type goes (`let c: Circle`). The constructor is a value, so the name is no type. Before, only `typesugar check --check=expanded` reported it.
