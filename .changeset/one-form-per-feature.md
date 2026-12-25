---
"@typesugar/codec": minor
"@typesugar/contracts": minor
"@typesugar/core": minor
"@typesugar/effect": minor
"@typesugar/eslint-plugin": minor
"@typesugar/fp": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/testing": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/type-system": minor
"@typesugar/typeclass": minor
"typesugar": minor
---

The older forms that 0.5 warned about are removed (PEP-070). Using one is the error TS9232, which names what to write:

- `match(value, { … })`: `match(value).case(…).then(…)`
- `let:` and `all:` blocks: `seq:` and `par:`
- a macro's decorator where it has a JSDoc tag, such as `@derive(Eq)`: `/** @derive(Eq) */`
- `@instance` and `@deriving`: `/** @impl … */` and `/** @derive(…) */`
- `@layer`, `@mock`, `@testCases`, `@laws` and `@verifyLaws`: the functions `layer`, `mock`, `testCases` and `laws`
- `registerExtension`, `registerExtensions` and `"use extension"`: `/** @extension */`, or nothing for the last
- `includeText`: `includeStr`
- `@contract`: `import "@typesugar/contracts/syntax"`

**Before you upgrade**, run `npx typesugar@0.5 fix --code TS9232`. It rewrites most of these. Later versions only rename,
turn decorators into tags and delete `"use extension"`. The TS9232 page of the docs lists each form.

`/** @service */` now needs an import from `@typesugar/effect` in its own file, and `laws`, `layer` and `testCases` need all
their arguments. The options `mode`, `onUndecidable` and `strict` of `VerifyOptions`, and the types `VerificationMode` and
`UndecidableAction`, are gone: only `@verifyLaws` read them. An instance that a library publishes with an `@instance` tag is found only by its type annotation. The diagnostic suppression rule `MacroDecorator` and the errors TS9402 and TS9403 are gone.
