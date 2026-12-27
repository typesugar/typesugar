---
"@typesugar/core": patch
"@typesugar/contracts": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/type-system": patch
---

`typesugar watch` sees more of what an edit changes in other files:

- A label that a module exports again (`import "@typesugar/effect/syntax/do"`, or your own module) works in an expression, `const xs = seq: { … }`. It gave syntax errors that `check` doesn't.
- A file whose macro looks at the whole project, such as `moduleIndex()`, is expanded again when any file changes.
- A call of an `@opaque` type's method is looked at again when a package begins or stops to export the function that it becomes, or when an import somewhere in the project makes that function importable.
- It goes on after a change of `jsx`, or of `type` in `package.json`. It ended with a crash when a file had a call of an extension, `p.same(q)`.

In JavaScript, an object or array cast to `any` where a refined type is wanted is an error, as in TypeScript: `half(/** @type {any} */ ({ n: -1 }))`.

A macro's tag below a comment line that opens and closes a code fence (` ```x``` `) is read. It was taken for a part of an example.
