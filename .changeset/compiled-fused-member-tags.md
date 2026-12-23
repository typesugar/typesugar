---
"@typesugar/effect": minor
---

`/** @compiled */` and `/** @fused */` work on a class's methods, getters and properties, as the decorators do. The tag used to do nothing there, so one you already have may now report what the decorator reports, such as a method `@compiled` can't compile.
