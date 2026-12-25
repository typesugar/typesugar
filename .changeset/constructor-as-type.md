---
"@typesugar/macros": patch
---

`typesugar check` and the editor now report "Cannot find name 'Circle'" when a constructor from `@derive(Destructure)` is written where a type goes (`let c: Circle`), in the file that derives it. The constructor is a value, so the name is no type. Before, only `typesugar check --check=expanded` reported it.
