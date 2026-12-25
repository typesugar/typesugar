---
"@typesugar/macros": patch
"@typesugar/transformer": patch
---

`typesugar watch` and the bundler plugins expand a file again when a module that only its `@impl import("…").T<X>` tag
names has changed. Before, the instance kept the typeclass's old members, and an error about a new one wasn't reported.
