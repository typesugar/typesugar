---
"@typesugar/codec": minor
"@typesugar/collections": minor
"@typesugar/contracts": minor
"@typesugar/contracts-refined": minor
"@typesugar/core": minor
"@typesugar/derive": minor
"@typesugar/effect": minor
"@typesugar/eslint-plugin": minor
"@typesugar/fp": minor
"@typesugar/fusion": minor
"@typesugar/graph": minor
"@typesugar/lsp-common": minor
"@typesugar/macros": minor
"@typesugar/mapper": minor
"@typesugar/math": minor
"@typesugar/parser": minor
"@typesugar/reflect": minor
"@typesugar/sql": minor
"@typesugar/std": minor
"@typesugar/strings": minor
"@typesugar/testing": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/ts-plugin": minor
"@typesugar/type-system": minor
"@typesugar/typeclass": minor
"@typesugar/typescript": minor
"@typesugar/units": minor
"@typesugar/validate": minor
"typesugar": minor
"unplugin-typesugar": minor
---

**Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.

- **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
- **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
- **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
- `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
- `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
- `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.
