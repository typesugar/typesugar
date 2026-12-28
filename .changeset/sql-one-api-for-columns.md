---
"@typesugar/sql": minor
---

**Breaking: the second API for column types and the `Simple*` API are gone.** They were older copies of `Get`, `Put`, `Meta`, `ConnectionIO` and `Transactor`.

| Gone                                                                                                     | Write instead                                                              |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `stringMeta`, `numberMeta`, `intMeta`, `bigintMeta`, `booleanMeta`                                       | `Meta.string`, `Meta.number`, `Meta.int`, `Meta.bigint`, `Meta.boolean`    |
| `dateMeta`, `dateOnlyMeta`, `uuidMeta`, `jsonMeta`, `bufferMeta`                                         | `Meta.date`, `Meta.dateOnly`, `Meta.uuid`, `Meta.json`, `Meta.buffer`      |
| `nullable(m)`, `optional(m)`, `arrayMeta(m)`                                                             | `Meta.nullable(m)`, `Meta.optional(m)`, `Meta.array(m)`                    |
| `makeGet`, `makePut`, `makeMeta`                                                                         | `Get.make`, `Put.make`, `Meta.make`, with the same arguments               |
| `LegacyGet`, `LegacyPut`, `LegacyMeta`, `LegacyRead`, `LegacyWrite`, `LegacySqlRow`, `LegacySqlTypeName` | The same types without `Legacy`                                            |
| `SimpleConnectionIO.query(q)`, `.query(q, decode)`                                                       | `ConnectionIO.queryMany(q)`, `ConnectionIO.queryMany(q, { read: decode })` |
| `SimpleConnectionIO.update(u)`                                                                           | `ConnectionIO.execute(u)`                                                  |
| `SimpleConnectionIO.pure(a)`, `.map(io, f)`, `.flatMap(io, f)`                                           | `ConnectionIO.pure(a)`, `io.map(f)`, `io.flatMap(f)`                       |
| `new SimpleTransactor(connection)`, `SimpleDbConnection`                                                 | `Transactor.fromConnection(client)`, with the driver's entry               |

What replaces them differs in these ways:

- `Meta.boolean` reads MySQL's `BIT(1)` and the string `"0"`.
- `Meta.buffer` reads a `Uint8Array`.
- `Meta.json` gives a string that isn't JSON text as it is. `jsonMeta` gave `null`.
- `Meta.dateOnly` writes the day of a `Date` at local midnight, as `pg` gives it. `dateOnlyMeta` wrote the day before in time zones ahead of UTC.
- `Meta.nullable(m).unsafeGet(null)` is `null`. `nullable(m).unsafeGet(null)` threw.
- `Meta.nullable(m).put(undefined)` is `null` for every type. `nullable(m).put(undefined)` threw, or gave `NaN` or `undefined`.
- `ConnectionIO.queryMany` leaves out a row that decodes to `null`. `SimpleConnectionIO.query` kept it.

**`summon` and `= implicit()` find `Get`, `Put` and `Meta` for `string`, `number`, `bigint`, `boolean`, `Date` and `Buffer`, and for arrays of these**: `summon<Get<Date>>()` is `Get.date`, and `summon<Get<Date[]>>()` is `Get.array(Get.date)`. It was TS9001. `Read.unit` and `Write.unit` are found for `void`. In three cases you have to help:

- `int`, `dateOnly`, `uuid` and `json` are never chosen for you. Pass the one you want: `Read.column("age", Get.int)`.
- Your own instance for one of these six types is only used in the file that declares it. In another file that imports `Get`, `Put` or `Meta`, pass it by hand: after `import "./mine.js"` alone, sql's is used without a message.
- For a `Buffer` value, say `Buffer` at the call. `Buffer.from` and `readFileSync` give a `Buffer<ArrayBuffer>`, which TypeScript treats as another type. With `function bind<A>(value: A, put: Put<A> = implicit())`, write `bind<Buffer>(bytes)`.

**A `Meta` is now a `Get` and a `Put`, and a `Codec` is a `Read` and a `Write`**, for TypeScript too, so `Read.column("name", Meta.string)` compiles.

**`Get`, `Put`, `Meta`, `Read`, `Write` and `Codec` have no `_tag` any more**: nothing read it. If you write an instance as an object, delete its line, such as `_tag: "Get",`. To tell a `Get` from a `Meta`, test for `"put" in x`.
