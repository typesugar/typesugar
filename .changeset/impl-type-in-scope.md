---
"@typesugar/macros": patch
"typesugar": patch
---

`@impl Functor<Option>` expands to the `Option` that the file has in scope. It took the first type of that name in any declaration file of the program, which could be another package's: then the instance wasn't checked against the typeclass, or its parameters had no types. Where the file has no `Option` in scope, that is an error, TS9305, at the tag.
