---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": minor
"@typesugar/sql": patch
"@typesugar/testing": patch
---

**Breaking, for macro authors:** a macro definition must say its `module`, the package that exports the macro. Without one, a macro was known only by its name, so it also ran for a function of that name imported from another package. `globalRegistry.register` now throws for it, and a file that imports the macro package gets an error (TS9707) that names the macro. If the source already says it, the built macros file is from before that: delete it and build again.

The fix is in the macro's definition:

```ts
defineExpressionMacro({
  name: "myMacro",
  module: "my-macros", // the package that exports myMacro
  expand(ctx, call, args) { ... },
});
```

For a project's own macros, the module is the `name` in the project's `package.json`. A labeled-block macro still has a `syntaxModule` instead.

The types ask for it too: `module` is required in every `define…Macro` call, in the options of `defineCustomDerive`, `defineCustomDeriveAst`, `defineFieldDerive` and `defineTypeFunctionDerive`, and as the last argument of `defineSyntaxMacro`, `defineRewrite` and `pipeline`. `registry.isImportScoped` is gone, since every macro now is.

The derives `Generic`, `Arbitrary`, `Read`, `Write`, `Codec` and `Meta` had no `module` and now do. They also say their `exportName`. On a derive this now means that a `/** @derive(Name) */` tag needs `Name`, or that export, imported by its name: an import of something else from the package, or `import * as`, doesn't turn the tag on. A derive that says no `exportName` works as before.

A package that defines one macro twice now gets the warning TS9704, which `tspc` counts as a failure. Until now the second definition was dropped without a word.

With `--cache`, a warning or error about a macro package that couldn't be used came back from the cache after the package had been fixed. It is no longer cached.
