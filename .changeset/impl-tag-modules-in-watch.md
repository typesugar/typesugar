---
"@typesugar/transformer": patch
---

`typesugar watch` and the bundler plugins expand a file again when a module that only an `@impl import("…").T<X>` tag
names has changed, whether the tag is in that file or in one it imports. Before, the instance kept the typeclass's old
members, and an error about a new one wasn't reported.
