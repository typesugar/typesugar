---
"@typesugar/sql": minor
---

**Breaking: the second API for column types and the `Simple*` API are gone.** They were older copies of `Get`, `Put`, `Meta`, `ConnectionIO` and `Transactor`.

| Gone                                                                                                     | Write instead                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `stringMeta`, `numberMeta`, `intMeta`, `bigintMeta`, `booleanMeta`                                       | `Meta.string`, `Meta.number`, `Meta.int`, `Meta.bigint`, `Meta.boolean` |
| `dateMeta`, `dateOnlyMeta`, `uuidMeta`, `jsonMeta`, `bufferMeta`                                         | `Meta.date`, `Meta.dateOnly`, `Meta.uuid`, `Meta.json`, `Meta.buffer`   |
| `nullable(m)`, `optional(m)`, `arrayMeta(m)`                                                             | `Meta.nullable(m)`, `Meta.optional(m)`, `Meta.array(m)`                 |
| `makeGet`, `makePut`, `makeMeta`                                                                         | `Get.make`, `Put.make`, `Meta.make`, with the same arguments            |
| `LegacyGet`, `LegacyPut`, `LegacyMeta`, `LegacyRead`, `LegacyWrite`, `LegacySqlRow`, `LegacySqlTypeName` | The same types without `Legacy`                                         |
| `SimpleConnectionIO.query(q)`, `.query(q, decode)`                                                       | `ConnectionIO.queryMany(q)`, `ConnectionIO.queryMany(q.map(decode))`    |
| `SimpleConnectionIO.update(u)`                                                                           | `ConnectionIO.execute(u)`                                               |
| `SimpleConnectionIO.pure(a)`, `.map(io, f)`, `.flatMap(io, f)`                                           | `ConnectionIO.pure(a)`, `io.map(f)`, `io.flatMap(f)`                    |
| `new SimpleTransactor(connection)`, `SimpleDbConnection`                                                 | `Transactor.fromConnection(client)`, with the driver's entry            |

The instances that stay read more than those did:

- `Meta.boolean` reads MySQL's `BIT(1)` and the string `"0"`.
- `Meta.buffer` reads a `Uint8Array`.
- `Meta.json` gives a string that isn't JSON text as it is. `jsonMeta` gave `null`.
- `Meta.dateOnly` writes the day of a `Date` at local midnight, as `pg` gives it. `dateOnlyMeta` wrote the day before in time zones ahead of UTC.
- `Meta.nullable(m).unsafeGet(null)` is `null`. `nullable(m).unsafeGet(null)` threw.
- `Meta.nullable(m).put(undefined)` is `null` for every type. `nullable(m).put(undefined)` threw, or gave `NaN` or `undefined`.
- `ConnectionIO.queryMany` leaves out a row that decodes to `null`. `SimpleConnectionIO.query` kept it.

**`summon` and `= implicit()` find `Get`, `Put` and `Meta` for `string`, `number`, `bigint`, `boolean`, `Date` and `Buffer`**: `summon<Get<Date>>()` is `Get.date`. It was TS9001. `Read.unit` and `Write.unit` are found for `void`. You pass or name an instance in these cases:

- `int`, `dateOnly` and `uuid` are second instances for their type, and `json` is for `unknown`.
- One of your own for these six types has to be in the file that uses it, if that file imports `Get`, `Put` or `Meta`: sql's is a member of the name imported. From `import "./mine.js"`, yours loses without a message.
- `Buffer.from` and `readFileSync` give a `Buffer<ArrayBuffer>`. For a parameter `= implicit()`, say `Buffer` at the call: `bind<Buffer>(bytes)`.

**A `Meta` is now a `Get` and a `Put`, and a `Codec` is a `Read` and a `Write`**, for TypeScript too, so `Read.column("name", Meta.string)` compiles.

**`Get`, `Put`, `Meta`, `Read`, `Write` and `Codec` have no `_tag` any more**: nothing read it. If you write an instance as an object, delete its line, such as `_tag: "Get",`. To tell a `Get` from a `Meta`, test for `"put" in x`.
