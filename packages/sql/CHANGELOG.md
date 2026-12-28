# @typesugar/sql

## 0.4.0

### Minor Changes

- a823361: **"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

  **More places where `implicit()` would throw are errors:**
  - TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
  - TS9017: `undefined` passed for such a parameter. This was TS9999.
  - TS9018: the function used as a value of a type without the parameter, as in `const print: (n: number) => string = log`, for a `log(value, S = implicit())`, or `promise.then(print)`. This passed the check and threw when it was called. The fix is a function that calls it, `(n) => log(n)`, and `typesugar fix` writes it. For an argument, and for a variable or member that can change, it is only offered. A function inside another value is found too, as in `const api: Api = table`, and so is a class with such a constructor, as in `make(HashSet<number>)`. `[1, 2].map(print)`, where `map` passes an index for the instance, says this in place of TypeScript's TS2345.

  **fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

  **math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.

- 5326bcb: **Breaking: `@derive(Read, Write, Codec)` writes `User.Read`, `User.Write` and `User.Codec`.** They were `ReadUser`, `WriteUser` and `CodecUser`, which `typesugar check` and the editor reported as unknown names.

  | Before                                 | Write instead                                               |
  | -------------------------------------- | ----------------------------------------------------------- |
  | `ReadUser`, `WriteUser`, `CodecUser`   | `User.Read`, `User.Write`, `User.Codec`                     |
  | `import { ReadUser } from "./user.js"` | `import { User } from "./user.js"`                          |
  | `@derive(Meta)` and `UserMeta`         | Import `Codec`, and write `@derive(Codec)` and `User.Codec` |

  `@derive(Codec)` alone wrote all three, and now writes only `User.Codec`. Derive `Read` and `Write` too if you use them.

  **`summon<Read<User>>()` and `= implicit()` find them.** It was TS9001.

  **A field can have any type with an instance**: with an `/** @impl */` `Get<Money>` in scope, `@derive(Read)` takes a `price: Money`, a `Money | null` and a `Money[]`. It was "unsupported type". A `Meta<Money>` serves where there is no `Get` or `Put`.

  **An instance of your own for a field that worked before is used now.** With a tagged `Get<string>` in the file, each `string` field goes through it.

  `Write`'s `write` is a method in its type now, `write(value: A)`, so that a class that derives it can extend one that does. An object with `write: (value) => …` is still a `Write`. As with std's typeclasses, a `Write<User>` now passes for a `Write` of a type with fewer fields. In a function of your own such as `save<A>(write: Write<A>, value: A)`, write `value: NoInfer<A>`, or a value that lacks a field is no longer an error; `valuesTyped` and `valuesManyTyped` do.

  These are refused now (TS9106):
  - A generic type, also if its type parameters have defaults. Declare the instance for one use of it, with `derived` from `typesugar`: `/** @impl */ export const readPage: Read<Page<string>> = derived<Read<Page<string>>>();`.
  - A type with a `#private` member, a symbol as a key, or an index signature. The row that was read lacked them.

  **`@typesugar/sql/macros` no longer exports the derive macros** or their helpers. The derivations are registered by the import, as before.

- 89eabbf: With the transformer, `Transactor` and `ConnectionIO.fromQueryable` find the instance themselves. Import the driver's or the query builder's entry, and pass only the pool, the client or the query:

  ```typescript
  import pg from "pg";
  import { ConnectionIO, Transactor } from "@typesugar/sql";
  import "@typesugar/sql/pg";
  import "@typesugar/sql/kysely";

  const xa = Transactor.fromPool(new pg.Pool());
  const users = await xa.run(
    ConnectionIO.fromQueryable(db.selectFrom("users").selectAll().compile())
  );
  ```

  The instances are also for a class of your own that extends the driver's, and for a client from `PGlite.create()`.

  A forgotten import is an error when you build (TS9001), and so is a pool passed to `fromConnection`. An instance passed by hand still works, and is how a project without the transformer uses sql.

- b2e35ab: `Transactor` runs on your driver's own pool or client, so there is no adapter to write:

  ```typescript
  import pg from "pg";
  import { Transactor } from "@typesugar/sql";
  import { pgPool } from "@typesugar/sql/pg";

  const xa = Transactor.fromPool(new pg.Pool(), pgPool());
  ```

  There is an entry for each of `pg`, `mysql2`, `better-sqlite3`, `node:sqlite` (Node 22.16 or later) and PGlite. Each gives an instance of the new typeclasses `Connection<C>` (one connection) and `ConnectionPool<P>`, and with it the database's dialect. For another driver, [write the instance](https://github.com/typesugar/typesugar/blob/main/docs/guides/sql.md#another-driver-or-a-test-double): a dialect and one function that runs a statement.

  On a client passed this way, and unlike before:
  - Programs on one connection run one after the other. Started at once, two transactions used to share one: the second failed with "cannot start a transaction within a transaction", and a failing one could undo what another program had written.
  - A pool's connection whose `ROLLBACK` failed is closed, not lent again. On a single connection, the next program starts by rolling back what was left.
  - A nested `transact()` always undoes only its own work.
  - `transact` fails if Postgres has undone the transaction. It does that after any error, also one that the program handled, and its `COMMIT` then reports success. To go on after an error, put `transact()` around the statement that may fail.

  `Get.buffer` and `Meta.buffer` also read a `Uint8Array`, which is what `node:sqlite` and PGlite give for bytes. They gave `null`.

  Deprecated, gone in typesugar 0.7.0: `DbConnection`, `DbConnectionPool`, `TransactorOptions` and `new Transactor(acquire, release)`. They work as before until then. Pass the driver's pool and its instance instead.

- 255a2d9: **Breaking: the second API for column types and the `Simple*` API are gone.** They were older copies of `Get`, `Put`, `Meta`, `ConnectionIO` and `Transactor`.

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

- e12c572: Queries built with Kysely or Drizzle run in a `ConnectionIO` program, on its connection and in its transaction, without an adapter:

  ```typescript
  import { kyselyQuery } from "@typesugar/sql/kysely";

  ConnectionIO.fromQueryable(db.selectFrom("users").selectAll().compile(), kyselyQuery());
  ```

  For Drizzle, pass `query.toSQL()` and `drizzleQuery` from `@typesugar/sql/drizzle`. [The guide](https://github.com/typesugar/typesugar/blob/main/docs/guides/sql.md#queryable-queries-from-other-libraries) says what differs from running the query with the library itself.

  An instance of `Queryable` now gives the SQL, `toSql(query): { sql, params }`, and the `Transactor` runs it. Deprecated, gone in typesugar 0.7.0: `QueryableCompanion.make(execute)`, whose instance ran the query itself. It works as before until then, with three changes to types:
  - A `Queryable` written as an object, without `make`, needs `toSql` now.
  - `Queryable<Q>` no longer has `execute`, so `instance.execute(query, conn)` doesn't compile on a value annotated with that type. Leave the annotation out, or run the query with `ConnectionIO.fromQueryable`.
  - `ConnectionIO.fromQueryable` gives `ConnectionIO<SqlRow[]>` unless you name another type; it was `ConnectionIO<unknown>`. It still is for an instance from `make`, if that isn't annotated as `Queryable<Q>`.

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [660dbac]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [7a99794]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [7a99794]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [be44101]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [768654d]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/macros@0.6.0

## 0.3.0

### Minor Changes

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- 75b2dc0: **Breaking:** the AND combinators print different SQL text, and a nested `transact()` no longer
  starts a second transaction.

  What to change:
  - `and`, `whereAnd`, `andTyped` and `whereAndTyped` put parentheses around each condition, so one
    containing `OR` keeps its meaning. Tests that compare SQL text need the new text.
  - A `transact()` inside a transaction no longer sends a second `BEGIN`. It uses the new optional
    `DbConnection.savepoint` method. Without that method it joins the outer transaction, which can't
    commit after a nested failure, even one the program handled.
  - `Fragment.or([])`, `orTyped()`, `Fragment.set({})`, `setTyped(write, {})`, `Fragment.values([])`
    and `valuesManyTyped(write, [])` throw instead of rendering incomplete SQL. `Fragment.set` leaves
    out `undefined` values, and also takes `[name, value]` pairs for names that need
    `Fragment.ident`.
  - `Meta.nullable(m).unsafeGet(null)` returns `null` instead of throwing.
  - `let:` blocks work on `ConnectionIO`: the package exports the `FlatMap` instance they need. If you
    export your own `FlatMap<ConnectionIO>` instance from another module, delete it: two of them are
    reported as ambiguous.
  - `@schema`, `parZip` and `parSequence` are gone. `@schema` had no effect. The other two ran their
    programs one after the other: use `zip` and `sequence`.
  - `@derive(Read)` and the other derives reject a generic type unless its type parameters have
    defaults, and a field whose type is your own class or interface named `Date`.
  - `Meta.json` returns a string that is not JSON text as it is. It returned `null`, which lost JSON
    strings that `pg` had already parsed.

  Fixed as well: a trailing line comment no longer swallows what is appended after it, `OFFSET`
  without `LIMIT` works in MySQL and SQLite, `RETURNING` inside a string literal or a CTE is not mistaken
  for the statement's own, `sql$` types `WITH … SELECT` rows and reports the same syntax warnings as `sql`, and
  the warnings ignore string literals.

- fa2e7ce: Fixes to tags, column values and transaction errors:
  - The `sql` and `sql$` macros only expand tags that come from `@typesugar/sql`. Drizzle's and Kysely's `sql` tags were rewritten as ours in a project that also used this package. A file that uses `sql` without importing it no longer gets the import added.
  - `Meta.dateOnly` writes back the day it read. A `Date` at local midnight, as `pg` returns for a `DATE` column, was written as the day before in time zones east of Greenwich.
  - `Meta.boolean` reads MySQL `BIT(1)` zero and `"0"` as `false`.
  - `Meta.nullable` writes NULL for `undefined`, so `@derive(Write)` accepts an omitted `Date | null` field.
  - `@derive` accepts `Buffer` fields with current `@types/node`.
  - When a rollback fails, `transact` throws the error that caused it, with the second one as `rollbackError`. A failed `BEGIN` is reported as itself, not as the failed rollback after it, and with `Transactor.fromConnection` it no longer rolls back a transaction that another call has open on the same connection.

- 4aad43f: **Breaking, security:** an unchecked string or a parsed JSON value can no longer end up in the SQL text where a
  name or a fragment is expected.

  What to change:
  - `select().join(table, on)` and `leftJoin`: `on` must be a fragment. Write
    `` sql$`p.user_id = u.id` ``, or `Fragment.raw(text)` for text you control.
  - An object shaped like a fragment (`{ segments, params }`) is no longer accepted as one anywhere:
    a parsed JSON body could be one, and its text went into the SQL. Build fragments with `sql`,
    `sql$` or `new Fragment(...)`.
  - Names with quotes around them (`'"order"'`) throw in `select()`, `Fragment.set`, `inList` and the
    other APIs that take a name. Pass `Fragment.ident("order")`, which `select()`, `inList`,
    `inListTyped`, `executeWithKeys` and `withGeneratedKeys` now accept.
  - `Fragment.ident(name, dialect)` is now `Fragment.ident(name)`. The name is quoted for the dialect
    the query is rendered with, so it is right for MySQL without saying so.

### Patch Changes

- 981455c: **Breaking, for macro authors:** a macro definition must say its `module`, the package that exports the macro. Without one, a macro was known only by its name, so it also ran for a function of that name imported from another package. `globalRegistry.register` now throws for it, and a file that imports the macro package gets an error (TS9707) that names the macro. If the source already says it, the built macros file is from before that: delete it and build again.

  The fix is in the macro's definition:

  ```ts
  defineExpressionMacro({
    name: "myMacro",
    module: "my-macros", // the package that exports myMacro
    expand(ctx, call, args) { ... },
  });
  ```

  For a project's own macros, the module is the `name` in the project's `package.json`. A labeled-block macro still has a `syntaxModule` instead.

  The types ask for it too: `module` is required in every `define…Macro` call, in the options of `defineCustomDerive`, `defineCustomDeriveAst`, `defineFieldDerive` and `defineTypeFunctionDerive`, and as the last argument of `defineSyntaxMacro`, `defineRewrite` and `pipeline`. `registry.isImportScoped` is gone, since every macro now is.

  The derives `Generic`, `Arbitrary`, `Read`, `Write`, `Codec` and `Meta` had no `module` and now do. They also say their `exportName`. On a derive this now means that a `/** @derive(Name) */` tag needs `Name`, or that export, imported by its name: an import of something else from the package, or `import * as`, doesn't turn the tag on. A derive that says no `exportName` works as before.

  A package that defines one macro twice now gets the warning TS9704, which `tspc` counts as a failure. Until now the second definition was dropped without a word.

  With `--cache`, a warning or error about a macro package that couldn't be used came back from the cache after the package had been fixed. It is no longer cached.

- Updated dependencies [212dc86]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [efab3ab]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [a2919d8]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [d79ab1c]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [5b7624b]
- Updated dependencies [f558a03]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [95f305d]
- Updated dependencies [fbebeac]
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [c79e079]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [0286567]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [8c8a3b6]
- Updated dependencies [bccf1db]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/core@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 12e2681: **Breaking:** removes the name-keyed runtime instance maps `getRegistry`, `putRegistry`, `metaRegistry`, `readRegistry`, `writeRegistry` and `codecRegistry`; `@derive(Read)` / `@derive(Write)` no longer add the generated instance to them under the type's name (two `User` types in different modules overwrote each other). Import the generated `ReadUser` / `WriteUser` / `CodecUser`, or the primitives `Get.string`, `Meta.number`, … directly. Also removes `registerSchema` from `@typesugar/sql/macros`: nothing filled its table, and `sql$` inference from it was never implemented.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0

## 0.1.2

### Patch Changes

- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- 93ea406: PEP-060 item 1: support TypeScript 6, reject TypeScript 7 with one clear error
  - **Peer range is now `typescript >=5.9.0 <7.0.0`** on every package (was
    `>=5.0.0 <6.0.0`). TypeScript 6.0.x still has the JavaScript compiler API typesugar
    is built on; TypeScript 7 (`typescript@latest` since 7.0) does not. The floor
    moved up from 5.0 because older releases were measured to break: before 5.5,
    Node's ESM loader sees none of TypeScript's named exports, so the CLI and the
    Vite plugin crash on their first `ts.*` access (5.0–5.3 also lack
    `checker.isTypeAssignableTo` and other APIs typesugar calls); 5.5–5.8 lack
    `checker.getNonPrimitiveType()`, so `@impl X<object>` instances never resolve.
    5.9.3 and 6.0.3 build, type-check and pass the core, transformer-core, macros,
    transformer, std and fp suites. The `library` and `macro-plugin` templates that
    `typesugar create` copies peer the same range, and all three templates now
    install `typescript ^5.9.3`.
  - **`typescript` is now an optional peer** of the packages whose runtime `.` entry
    never loads it: codec, collections, contracts, erased, fp, fusion, mapper, parser,
    strings, testing, units, validate and the `typesugar` umbrella. Their `./macros`
    entries still need TypeScript at build time. `check:runtime-purity` now fails if a
    package with an optional peer loads `typescript` from its `.` entry, directly or
    through a dependency.
  - **TypeScript version guard.** `@typesugar/core` exports `assertSupportedTypeScript`,
    `getUnsupportedTypeScriptReason`, `UnsupportedTypeScriptError`,
    `SUPPORTED_TYPESCRIPT_RANGE` and `TYPESCRIPT_SUPPORT_URL`. `@typesugar/macros` runs
    it first thing at load, and the transformer (pipeline, ts-patch factory, and the
    language-service plugin, which checks tsserver's own TypeScript), `transformCode`,
    unplugin, the LSP server and the ESLint processors call it before their first
    compiler-API access. On TypeScript 7 they all stop with
    `[typesugar] TypeScript 7.0.2 is not supported: TypeScript 7 removed the JavaScript
compiler API that typesugar's transformer needs. Install typescript@6 (or 5.9+) as a
devDependency for typesugar (npm i -D typescript@6); see
https://typesugar.org/getting-started/troubleshooting#typescript-7` instead of an
    opaque `Cannot read properties of undefined (reading 'ES2022')`. TypeScript older
    than 5.9, or a module missing `ts.factory` / `ts.createProgram`, is rejected the
    same way.

- e365b8d: The doc comments of sql's `Read`/`Write`/`Codec` derive macros, and the `macro-plugin` template's
  `@example`, began a line with `@derive(...)` on a `const`, which is a real JSDoc tag there: it was
  ignored before, and is now error TS9102. They name the derive in code text (or a fenced example)
  instead.
- bbbc486: Source comments on the `*Registry` maps say what they are: name-keyed runtime maps for your own
  code, which nothing in typesugar reads (compile-time resolution finds instances in scope). They
  used to say instance resolution used them and that `@deriving(Read)` generated code reading them.
  The JSDoc examples use `/** @derive(Read) */`.
- 16bf668: `toSnakeCase` (and the column names `@derive(Read)`/`@derive(Write)`/`deriveRead` default to)
  treats a run of capitals as one word: `"HTMLParser"` is `"html_parser"` and `"userID"` is
  `"user_id"`, and so is a plural one: `"userIDs"` is `"user_ids"`, `"imageURLs"` is
  `"image_urls"`. Every capital used to get its own underscore (`"_h_t_m_l_parser"`, `"user_i_d"`). The
  sql examples run again with the current APIs (`Meta.get`/`put`, `deriveRead` column configs, the
  `ConnectionIO` class and `Transactor.fromConnection`, `toQuery()`/`toUpdate()`).
- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [f3c8949]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [a7158b3]
- Updated dependencies [c5ebf64]
- Updated dependencies [ec2188f]
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [413f98f]
- Updated dependencies [bec2d2b]
- Updated dependencies [fbf4ef1]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [75f1968]
- Updated dependencies [e016c8d]
- Updated dependencies [c9a1e3e]
- Updated dependencies [624d80a]
- Updated dependencies [810c4d8]
- Updated dependencies [e0ba26b]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [b893cb6]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [05dbbcb]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [3e05585]
- Updated dependencies [95b6631]
- Updated dependencies [f471698]
- Updated dependencies [5da6803]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [616d213]
- Updated dependencies [dca9c00]
- Updated dependencies [cf7c08b]
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [2f1744b]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/core@0.2.0
  - @typesugar/macros@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
