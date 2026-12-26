---
"@typesugar/transformer": patch
---

`typesugar check` and the other commands print all of a long output into a pipe that is read slowly. On macOS and Windows the end was lost, with the last errors and their number. And `check` and `build` are faster for a file with many errors: 3,000 in one file took 16 s, and take 2 s.
