---
"@typesugar/core": patch
---

After `ctx.safeRef("Eq", "@a/x")` returns the bare name `Eq`, `ctx.ensureImport("Eq", "@b/y")` returns an alias. It used to import `Eq` from `@b/y`, so both references meant that one. A bare name from `safeRef` still comes with no import; the macro adds it.
