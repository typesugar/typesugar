---
"@typesugar/codec": patch
---

Migrations no longer lose data when a version reuses a name from the version before it. Swapping two fields' names, shifting names along, renaming onto a removed field's name, and replacing a removed field with a new one of the same name all dropped or mixed up values, although `validateSchema` accepted the schema.

Also fixed: `fieldsAtVersion` gives a renamed field its old name for versions before the rename; an added field called `constructor` or `toString` gets its default; `build()` returns a schema that later `.field()` calls don't change; a malformed `bigint` error names the field; the binary codec keeps a string's leading byte-order mark.
