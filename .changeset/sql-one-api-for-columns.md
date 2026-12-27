---
"@typesugar/sql": minor
---

**Breaking: the second API for column types and the `Simple*` API are gone.** No guide named them. They were older copies of `Get`, `Put`, `Meta`, `ConnectionIO` and `Transactor`, and had drifted from them.

| Gone                                                                                                     | Write instead                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `stringMeta`, `numberMeta`, `intMeta`, `bigintMeta`, `booleanMeta`                                       | `Meta.string`, `Meta.number`, `Meta.int`, `Meta.bigint`, `Meta.boolean` |
| `dateMeta`, `dateOnlyMeta`, `uuidMeta`, `jsonMeta`, `bufferMeta`                                         | `Meta.date`, `Meta.dateOnly`, `Meta.uuid`, `Meta.json`, `Meta.buffer`   |
| `nullable(m)`, `optional(m)`, `arrayMeta(m)`                                                             | `Meta.nullable(m)`, `Meta.optional(m)`, `Meta.array(m)`                 |
| `makeGet`, `makePut`, `makeMeta`                                                                         | `Get.make`, `Put.make`, `Meta.make`, with the same arguments            |
| `LegacyGet`, `LegacyPut`, `LegacyMeta`, `LegacyRead`, `LegacyWrite`, `LegacySqlRow`, `LegacySqlTypeName` | The same types without `Legacy`                                         |
| `SimpleConnectionIO.query(q)`, `.update(u)`                                                              | `ConnectionIO.queryMany(q)`, `ConnectionIO.execute(u)`                  |
| `SimpleConnectionIO.pure(a)`, `.map(io, f)`, `.flatMap(io, f)`                                           | `ConnectionIO.pure(a)`, `io.map(f)`, `io.flatMap(f)`                    |
| `new SimpleTransactor(connection)`, `SimpleDbConnection`                                                 | `Transactor.fromConnection(client)`, with the driver's entry            |

The instances that stay read more than those did:

- `Meta.boolean` reads MySQL's `BIT(1)` and the string `"0"`.
- `Meta.buffer` reads a `Uint8Array`.
- `Meta.json` gives a string that isn't JSON text as it is. `jsonMeta` gave `null`.
- `Meta.dateOnly` writes the day of a `Date` at local midnight, as `pg` gives it. `dateOnlyMeta` wrote the day before in time zones ahead of UTC.
- `Meta.nullable(m).unsafeGet(null)` is `null`. `nullable(m).unsafeGet(null)` threw.

**`summon` and `= implicit()` find `Get`, `Put` and `Meta` for `string`, `number`, `bigint`, `boolean`, `Date` and `Buffer`**: `summon<Get<Date>>()` is `Get.date`. It was TS9001. The others, such as `Meta.int` and `Meta.uuid`, are second instances for a type, so you pass them. `Read.unit` and `Write.unit` are found for `void`.

**A `Meta` is now a `Get` and a `Put`, and a `Codec` is a `Read` and a `Write`**, for TypeScript too, so `Read.column("name", Meta.string)` compiles. For that, `_tag` in the type `Get` is `"Get" | "Meta"`, and likewise in the other three.
