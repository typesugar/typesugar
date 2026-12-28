---
"@typesugar/fp": patch
---

`seq:` over `Either` keeps the type of the errors. It gave `Either<unknown, A>`, which an `Either<string, A>` doesn't accept.
