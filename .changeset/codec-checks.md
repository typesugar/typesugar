---
"@typesugar/codec": minor
---

Breaking: the JSON codec and `@codec` now refuse schemas, types and data they used to accept and get wrong.

`@codec` reports a compile error for:

- a field JSON can't give back: `Set`, `Map`, typed arrays, functions, objects with methods or getters, an `undefined` array item, and a `Date` or `bigint` inside an array, object or union. A field that is itself a `Date` or `bigint` still works.
- a `private` or `protected` field, which was written to the data. Make it public, or name it `#field` to leave it out.
- a broken evolution rule, such as `@since(5)` in a version 2 schema. These were found only when a codec was built.
- a file where a value called `<Name>Schema`, the constant it generates, is already in scope.

It now records the annotations of inherited fields, keeps fields whose names start with `__` (such as `__typename`), and marks a field optional when its type admits `undefined` or is `any` or `unknown`.

`decode` and `decodeAny` throw for data that isn't an object, a malformed `__v`, a missing required field, a `"date"` that isn't `YYYY-MM-DD` with an optional time, and a `"bigint"` that isn't a string of digits. An absent field with a `defaultValue` gets it. `encode` throws for a missing required field, and for a `"date"` or `"bigint"` field that holds anything else.

`validateSchema` also finds duplicate names, unknown field types, versions that aren't integers of at least 1, renames outside the versions that have the field, renames whose old field stays, defaults of the wrong type for a `date` or `bigint`, a field or old name `__v`, and a field name `__proto__`. A field that starts as a rename of a declared field no longer needs a `defaultValue`. `createJsonCodec` throws for a schema that breaks a rule or has the format `"binary"`.

In `@typesugar/codec/macros`, `readFieldMeta(member)` replaces `collectFieldMeta(declaration)`.
