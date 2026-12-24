---
"@typesugar/core": minor
"@typesugar/transformer": minor
"@typesugar/macros": patch
"@typesugar/sql": patch
"@typesugar/testing": patch
---

typesugar now prints a warning (TS9707) when it loads a macro package whose macros don't say their `module`. Without one, a macro is known only by its name, so it also ran for a function of that name imported from another package. The fix is in the macro's definition:

```ts
defineExpressionMacro({
  name: "myMacro",
  module: "my-macros", // the package that exports myMacro
  expand(ctx, call, args) { ... },
});
```

The warning is printed once for each package. The macros still expand, and the build doesn't fail.

The derives `Generic`, `Arbitrary`, `Read`, `Write`, `Codec` and `Meta` had no `module` and now do. They also say their `exportName`. On a derive this now means that a `/** @derive(Name) */` tag needs `Name`, or that export, imported by its name: an import of something else from the package, or `import * as`, doesn't turn the tag on. A derive that says no `exportName` works as before.
