---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": minor
"@typesugar/codec": minor
"@typesugar/contracts": minor
"@typesugar/effect": minor
"@typesugar/testing": minor
"@typesugar/type-system": patch
---

Decorators are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them:

| Retired                                                                                                 | Write                                                                        |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `@derive(Eq)`, `@impl("Eq<P>")`, `@typeclass`, `@opaque`, `@service` and every other one that has a tag | `/** @derive(Eq) */`                                                         |
| `@since(2)`, `@renamed(…)`, `@removed(…)` and `@defaultValue(…)` on a field of a codec                  | `/** @since(2) */`                                                           |
| `@mock`                                                                                                 | `const mockUsers = mock<Users>()`                                            |
| `@testCases([{ a: 1 }])`                                                                                | `testCases(test, [[1]])` after the function                                  |
| `@layer(Repo, { requires: [Db] })`                                                                      | `const live = layer<Repo, [Db]>(impl)`                                       |
| `@laws(…)`, `@verifyLaws(…)`                                                                            | `laws(instance, myLaws, { arbitrary })` in a test file; no automatic rewrite |

Most of these decorators were never valid TypeScript: `tsc` allows none on an interface, a type, a function or a `const`. A tag is valid everywhere. The old fix for TS1206 is gone, since TS9232 has the same one.

A macro of your own says how it is written with `form`: `"tag"`, `"decorator"` or `"retired"`. Without it, its decorator gets the warning only where TypeScript allows none.

Also fixed:

- An import that only a JSDoc tag uses under another name (`import { derive as d }`) is no longer reported as unused.
- `@typesugar/macros` and `@typesugar/transformer-core` no longer export `hasExtensionDecorator`. `decoratorMacro` of `@typesugar/core` tells what a decorator's name means.
- `@phantom` and the effect annotations of `@typesugar/type-system` find a decorator by the file's imports, not by its name.
- `@layer(Cache)` and `requires: [Cache]` find the file's own `interface Cache`. The browser's global `Cache` was taken for the service.
