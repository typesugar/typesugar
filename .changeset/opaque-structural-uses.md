---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

New error TS9230, under `--check=expanded`: an `@opaque` value used as a structural type. Its interface has a `value` or a method that the run-time value lacks, so TypeScript accepts it for `{ value: number }`, for a constraint such as `T extends { value: string }`, or in a spread (`{ ...meters }`), and the code that receives it reads `undefined` or throws. Earlier versions reported some of these as TS2322, TS2344 or TS2698, and the default check did so inside `match` and `let:`; now `--check=expanded` (and `--strict`, the bundler plugins' `strict` and the editor) reports them, and the default check doesn't. Pass what the other type needs instead (`total([{ value: m.value }])`), or write a function that takes `Meters`.

**Breaking:** a `value` accessor that only some of the underlying type's values have, such as `value: string` on `@opaque { value: string } | string`, is an error where it is declared, in every build. No read of it could be right for all of them. Declare the whole type (`value: { value: string } | string`), or use another name and export a function that reads it.

TS9228 no longer reports a member of a mapped type (`Readonly<Point>`) that the run-time value does have.

An `@ts-expect-error` over a TS9228 or TS9230 counts as used in the editor, and in a file that the macros don't change.

`@typesugar/core` adds `programWithInsertions`, and `askMember` and `hasMember` take `copied`, to ask about a copy of the value. `survivingMemberDiagnostics` of `@typesugar/transformer-core` takes a set for the `@ts-expect-error`s it answers.
