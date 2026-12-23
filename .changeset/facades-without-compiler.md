---
"@typesugar/typeclass": minor
"@typesugar/derive": minor
"@typesugar/reflect": minor
---

**Breaking:** `@typesugar/typeclass`, `@typesugar/derive` and `@typesugar/reflect` no longer export macro definitions and macro-authoring helpers. Import these from `@typesugar/macros` instead:

- from `typeclass`: `typeclassAttribute`, `implAttribute`, `summonMacro`, `derivedMacro`, `extendMacro`, `tryExtractSumType`, `instanceVarName`, `registerHKTExpansion`
- from `derive`, functions: `createDerivedFunctionName`, `defineCustomDerive`, `defineCustomDeriveAst`, `defineFieldDerive`, `defineTypeFunctionDerive`, `genericDerive`, `showProduct`, `showSum`, `eqProduct`, `eqSum`, `ordProduct`, `hashProduct`, `deriveShowViaGeneric`, `deriveEqViaGeneric`, `registerGenericDerivation`, `stdTypeclass`, `getGenericDerivation`, `hasGenericDerivation`, `tryDeriveViaGeneric`, `clearDerivationCaches`, `makePrimitiveChecker`
- from `derive`, types: `SimpleFieldInfo`, `SimpleTypeInfo`, `Product`, `Sum`, `Field`, `Variant`, `Generic`, `Rep`, `GenericMeta`, `GenericDerivation`, `DerivationResult`, `TypeclassKey`
- from `reflect`: `reflectAttribute`, `typeInfoMacro`, `fieldNamesMacro`, `validatorMacro`

Importing one of the three packages no longer registers the built-in macros. A script that relied on that needs `import "@typesugar/macros"`. The transformer and the bundler plugins load them as before.

The functions, markers and types an application uses (`summon`, `implicit`, `derive`, `Eq`, `typeInfo`, `TypeInfo`, ...) are unchanged. Importing one no longer bundles the TypeScript compiler: an app that used `implicit` from `@typesugar/typeclass` was 3.9 MB minified, and its browser bundle failed to build.
