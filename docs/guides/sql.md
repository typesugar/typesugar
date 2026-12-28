# SQL DSL

Doobie-inspired type-safe SQL for TypeScript with compile-time validation.

`@typesugar/sql` provides a comprehensive SQL DSL inspired by Scala's [Doobie](https://tpolecat.github.io/doobie/) library. Build composable SQL queries with the `sql` tagged template, get compile-time SQL validation, and execute with `ConnectionIO` — a free monad for pure, composable database operations.

**Key Features:**

- **Composable SQL fragments** — Build queries from reusable, type-safe pieces
- **Compile-time type inference** — the `sql$` macro infers parameter and result types
- **Pure database operations** — `ConnectionIO` separates description from execution
- **Doobie-style typeclasses** — `Get`/`Put`/`Meta` for columns, `Read`/`Write`/`Codec` for rows
- **Query builders** — run Kysely's and Drizzle's queries in the same programs

## Installation

```bash
npm install @typesugar/sql
# or
pnpm add @typesugar/sql
```

## Quick Start

```typescript
import { sql, Query, ConnectionIO, Transactor } from "@typesugar/sql";

const name = "Alice";
const age = 30;

const query = sql`SELECT * FROM users WHERE name = ${name} AND age > ${age}`;

console.log(query.text); // "SELECT * FROM users WHERE name = $1 AND age > $2"
console.log(query.params); // ["Alice", 30]
```

A fuller example combining typed queries, `ConnectionIO`, and a `Transactor`:

```typescript
import pg from "pg";
import { sql$, ConnectionIO, Transactor, Read } from "@typesugar/sql";
import "@typesugar/sql/pg";

// Define your type and derive its row decoder, `User.Read`
/** @derive(Read) */
interface User {
  id: number;
  name: string;
  email: string;
}

// Typed query: parameter types inferred from the interpolations, row type given explicitly
const findUser = (userId: number) => sql$<User>`
  SELECT id, name, email FROM users WHERE id = ${userId}
`;

// Build a pure database program
const program = ConnectionIO.query(findUser(1).toQuery(), User.Read).flatMap((user) =>
  user
    ? ConnectionIO.pure(user.name)
    : ConnectionIO.execute(sql$`INSERT INTO users (id) VALUES (${1})`.toUpdate()).map(
        () => "created"
      )
);

// Execute it on your driver's own pool
const transactor = Transactor.fromPool(new pg.Pool());
const result = await transactor.transact(program);
```

## SQL Fragments

### Basic SQL Queries

The `sql` tagged template creates composable SQL fragments with automatic parameter numbering:

```typescript
import { sql, Fragment, Query, Update } from "@typesugar/sql";

const name = "Alice";
const age = 30;

const query = sql`SELECT * FROM users WHERE name = ${name} AND age > ${age}`;

console.log(query.text); // "SELECT * FROM users WHERE name = $1 AND age > $2"
console.log(query.params); // ["Alice", 30]
```

### Composable Fragments

Fragments can be nested and composed — inner fragments are inlined with correct parameter renumbering:

```typescript
import { sql } from "@typesugar/sql";

const whereClause = sql`WHERE active = ${true}`;
const orderBy = sql`ORDER BY created_at DESC`;

const query = sql`
  SELECT * FROM users
  ${whereClause}
  ${orderBy}
  LIMIT ${10}
`;
// SELECT * FROM users WHERE active = $1 ORDER BY created_at DESC LIMIT $2
// params: [true, 10]
```

### Conditional Fragment Building

Build dynamic queries by conditionally including fragments:

```typescript
import { sql, Fragment } from "@typesugar/sql";

const buildQuery = (filters: { name?: string; age?: number; active?: boolean }) => {
  let query = sql`SELECT * FROM users WHERE 1=1`;

  if (filters.name) {
    query = sql`${query} AND name = ${filters.name}`;
  }
  if (filters.age) {
    query = sql`${query} AND age >= ${filters.age}`;
  }
  if (filters.active !== undefined) {
    query = sql`${query} AND active = ${filters.active}`;
  }

  return query;
};

const query = buildQuery({ name: "Alice", age: 25 });
// SELECT * FROM users WHERE 1=1 AND name = $1 AND age >= $2
```

### Typed Queries and Updates

Convert fragments to typed queries or updates:

```typescript
import { sql, Query, Update } from "@typesugar/sql";

interface User {
  id: number;
  name: string;
  email: string;
}

const getUserById = (id: number): Query<User> =>
  sql`SELECT id, name, email FROM users WHERE id = ${id}`.toQuery<User>();

const updateUser = (id: number, name: string): Update =>
  sql`UPDATE users SET name = ${name} WHERE id = ${id}`.toUpdate();
```

## TypedFragment — Compile-Time Type Tracking

`TypedFragment<P, R>` extends `Fragment` with compile-time parameter and result type tracking:

- **`P`**: Tuple of parameter types (what goes in)
- **`R`**: Result row type (what comes out)

### Basic Usage

```typescript
import { TypedFragment, TypedQuery, TypedUpdate, sql$ } from "@typesugar/sql";

// Parameter types inferred from interpolations
const byId = sql$`WHERE id = ${0}`;
// TypedFragment<[number], void>

// Explicit result type
const selectUsers = sql$<User>`SELECT id, name, email FROM users`;
// TypedFragment<[], User>

// Composition preserves and concatenates types
const query = selectUsers.append(byId);
// TypedFragment<[number], User>
```

### TypedFragment Methods

```typescript
class TypedFragment<P extends readonly unknown[], R> {
  // Composition
  append<P2, R2>(other: TypedFragment<P2, R2>): TypedFragment<[...P, ...P2], R>;
  prepend<P2, R2>(other: TypedFragment<P2, R2>): TypedFragment<[...P2, ...P], R2>;
  parens(): TypedFragment<P, R>;

  // Conversion
  toQuery(): TypedQuery<P, R>;
  toUpdate(): TypedUpdate<P>;
  toFragment(): Fragment;
}
```

### TypedQuery Methods

`TypedQuery<P, R>` wraps a typed fragment for SELECT operations. A query can
carry its own row decoder and cardinality, which apply when it runs:

```typescript
class TypedQuery<P extends readonly unknown[], R> {
  // Decode each row with a Read instance
  to<R2>(read: Read<R2>): TypedQuery<P, R2>;

  // Transform each row (after the decoder, or on the raw row if there is none;
  // a null row stays null)
  map<R2>(f: (row: R) => R2): TypedQuery<P, R2>;

  // Cardinality, checked when the query runs
  unique(): TypedQuery<P, R>; // fails unless exactly one row comes back
  option(): TypedQuery<P, R | null>; // null for zero rows, fails for more than one

  // Decode one row with this query's decoder
  decode(row: SqlRow): R | null;

  // Get SQL (default dialect: Postgres `$n`; pass "mysql" / "sqlite" for `?`)
  toSql(dialect?: DialectLike): { sql: string; params: readonly SqlParam[] };
}
```

Build the decoder on the query, then run it with `ConnectionIO.query(q)` or
`ConnectionIO.queryMany(q)` and no `Read` argument:

```typescript
const q = sql$<User>`SELECT id, name, email FROM users WHERE id = ${id}`
  .toQuery()
  .to(User.Read)
  .map((u) => u.name.toUpperCase())
  .unique();

const name = await transactor.run(ConnectionIO.query(q)); // "ALICE"
```

Passing a `Read` to `ConnectionIO.query`/`queryMany` for a query that already
decodes its rows (via `.to()` or `.map()`) throws a `TypeError`, rather than
silently picking one of the two decoders.

### TypedUpdate Methods

`TypedUpdate<P>` wraps a typed fragment for INSERT/UPDATE/DELETE operations:

```typescript
class TypedUpdate<P extends readonly unknown[]> {
  // A program that executes the update and returns the affected row count
  // (the same as ConnectionIO.execute(this))
  run(): ConnectionIO<number>;

  // Appends ` RETURNING <columns>` (unless the statement already has one);
  // columns must be plain identifiers, and an empty list throws
  withGeneratedKeys<K extends string>(...columns: K[]): TypedQuery<P, Record<K, unknown>>;

  // Get SQL (default dialect: Postgres `$n`)
  toSql(dialect?: DialectLike): { sql: string; params: readonly SqlParam[] };
}

// Example: Insert with returning generated ID
const insert = sql$`
  INSERT INTO users (name, email) VALUES (${name}, ${email})
`.toUpdate();

const affected = await transactor.run(insert.run()); // number of rows inserted

const withId = insert.withGeneratedKeys("id");
// TypedQuery<[string, string], { id: unknown }>
// SQL: "INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id"
```

### TypedFragment Combinators

```typescript
import {
  emptyTyped,
  intercalateTyped,
  andTyped,
  orTyped,
  commasTyped,
  inListTyped,
  valuesTyped,
  valuesManyTyped,
  setTyped,
  whenTyped,
  whereAndTyped,
} from "@typesugar/sql";

// Join conditions with AND
const conditions = andTyped(sql$`name = ${"Alice"}`, sql$`city = ${"Paris"}`);
// SQL: "(name = $1) AND (city = $2)"

// Join conditions with OR (wrapped in parentheses, like Fragment.or)
const alternatives = orTyped(sql$`status = ${"active"}`, sql$`role = ${"admin"}`);
// SQL: "(status = $1 OR role = $2)"

// Type-safe IN clause (the column name must be a plain identifier)
const inClause = inListTyped("id", [1, 2, 3]);
// SQL: "id IN ($1, $2, $3)"
// TypedFragment<number[], void>

// Type-safe VALUES clause for INSERT
const values = valuesTyped(NewUser.Write, { name: "Alice", email: "alice@example.com" });
// SQL: "($1, $2)"

// Batch INSERT with multiple rows
const batchValues = valuesManyTyped(NewUser.Write, [
  { name: "Alice", email: "alice@example.com" },
  { name: "Bob", email: "bob@example.com" },
]);
// SQL: "($1, $2), ($3, $4)"

// Type-safe SET clause for UPDATE — only the fields present in the partial value
// are written. Needs a Write with per-field metadata: @derive(Write), deriveWrite(),
// or Write.make(columns, extractors, fields).
const setClause = setTyped(NewUser.Write, { name: "Bob" });
// SQL: "name = $1"

// Conditional fragment
const maybeFilter = whenTyped(showInactive, sql$`active = ${false}`);

// Build WHERE clause from optional conditions
const where = whereAndTyped(
  sql$`name = ${"Alice"}`,
  city ? sql$`city = ${city}` : null,
  team ? sql$`team = ${team}` : null
);
// SQL: "WHERE (name = $1) AND (city = $2) AND (team = $3)"
// Only includes non-null conditions
```

`andTyped`, `orTyped`, `commasTyped` and `whereAndTyped` concatenate the
fragments' parameter tuples in order, so fragments with different parameter
types combine: ``andTyped(sql$`name = ${"Alice"}`, sql$`age > ${21}`)`` is a
`TypedFragment<[string, number], void>`. In `whereAndTyped`, a `null`,
`undefined` or `false` condition contributes no parameters.

Each condition gets its own parentheses, so one that contains an `OR` keeps its meaning. Empty fragments (what `whenTyped(false, …)` gives) are
skipped. With nothing left to join, `andTyped` and `whereAndTyped` give the empty fragment,
and `orTyped` throws, because "any of no conditions" is false and dropping it would match
every row. `Fragment.and`, `Fragment.whereAnd` and `Fragment.or` do the same.

`Fragment.set({ name, email })` leaves out a field whose value is `undefined` and writes
`NULL` for `null`. It throws when no field is left, as `setTyped` does, and `Fragment.values`
and `valuesManyTyped` throw when they get no rows.

## The sql$ Macro — Compile-Time Type Inference

The `sql$` macro parses SQL at compile time to infer parameter and result types.

### Basic Parameter Inference

```typescript
// Types inferred from interpolated expressions
const findUser = sql$`SELECT * FROM users WHERE id = ${userId}`;
// userId: number => TypedFragment<[number], SqlRow>
```

Interpolated values are bound as parameters; an interpolated `Fragment` / `TypedFragment`
is spliced in (its parameters are renumbered), exactly as with `sql`.

### Explicit Result Type

```typescript
const findUser = sql$<User>`SELECT id, name FROM users WHERE id = ${userId}`;
// TypedFragment<[number], User>
```

Without a type argument, a statement that returns rows is typed `Record<string, unknown>`
whatever its columns; `sql$` does not read your database schema.

### Query Builder DSL

For complex queries, use the fluent query builder:

```typescript
import { select, sql$ } from "@typesugar/sql";

const query = select<User>("id", "name", "email")
  .from("users")
  .where(sql$`active = ${true}`)
  .andWhere(sql$`age > ${21}`)
  .join("profiles", sql$`profiles.user_id = users.id`)
  .leftJoin("preferences", sql$`preferences.user_id = users.id`)
  .orderBy("created_at DESC", "name ASC")
  .limit(10)
  .offset(20)
  .build(); // or .build("mysql") for `?` placeholders

// { sql: "SELECT id, name, email FROM users JOIN profiles ON ... WHERE (active = $1) AND (age > $2) ORDER BY ... LIMIT 10 OFFSET 20",
//   params: [true, 21] }
```

A column, table or ORDER BY name is a plain identifier or a [`Fragment.ident(...)`](#dialects-and-identifiers);
anything else throws. Conditions (`where`, and the `on` of `join`/`leftJoin`) are fragments, so
the values in them stay bound parameters. For a condition you hold as a string and control,
use `Fragment.raw(text)`, never with user input.

`offset(n)` without `limit(n)` works in every dialect: MySQL and SQLite, which have no
`OFFSET` on its own, get a `LIMIT` that never cuts anything off.

## Dialects and Identifiers

Every renderer (`fragment.query`, `fragment.render()`, `toSql()`, `select(...).build()`,
both Transactors) uses one placeholder dialect. A `Transactor` takes it from the
[driver's instance](#creating-a-transactor). Everywhere else the default is **Postgres** (`$1, $2, …`).

```typescript
import { sql, Transactor } from "@typesugar/sql";
import "@typesugar/sql/mysql2";

sql`a = ${1}`.render("mysql"); // { text: "a = ?", params: [1] }
typedQuery.toSql("sqlite"); // "?" placeholders
Transactor.fromPool(pool); // everything this transactor runs uses `?`
```

Identifiers can't be parameterised. APIs that take a column or table name (`Fragment.set`,
`Fragment.inList`, `inListTyped`, `select()`, `executeWithKeys` and `withGeneratedKeys`
columns) accept a plain identifier as a string: letters, digits, `_` and `$`, optionally
dotted like `public.users`. It goes into the SQL unquoted, so Postgres folds its case as
usual. Any other string throws, including one that already has quotes around it.

For any other name, pass `Fragment.ident(name)`. It is quoted when the query is rendered, for
the dialect it is rendered for. `Fragment.set` takes such names in `[name, value]` pairs.
`setTyped` takes its names from the `Write`, so it can't use them:

```typescript
const orders = Fragment.ident("order items");
const query = select("*").from(orders);

query.build().sql; // SELECT * FROM "order items"
query.build("mysql").sql; // SELECT * FROM `order items`

Fragment.set([[Fragment.ident("order"), 1]]).text; // SET "order" = $1

Fragment.ident('order"s').text; // "order""s"
quoteIdent("public.users"); // "public"."users" (a string, not a fragment)
```

## SQL Typeclasses — Doobie-Style Type Mapping

The package provides a complete typeclass hierarchy for SQL ↔ TypeScript mapping:

```
                   ┌─────────┐
                   │  Meta   │  (bidirectional single-column)
                   └────┬────┘
                   ┌────┴────┐
              ┌────┴───┐ ┌───┴────┐
              │  Get   │ │  Put   │  (single-column read/write)
              └────────┘ └────────┘

                   ┌─────────┐
                   │  Codec  │  (bidirectional row-level)
                   └────┬────┘
                   ┌────┴────┐
              ┌────┴───┐ ┌───┴────┐
              │  Read  │ │ Write  │  (row-level read/write)
              └────────┘ └────────┘
```

### Get/Put — Column-Level Mapping

```typescript
import { Get, Put } from "@typesugar/sql";

// Get<A>: Read a single SQL column as type A
interface Get<A> {
  readonly get: (value: unknown) => A | null;
  readonly unsafeGet: (value: unknown) => A;
  readonly sqlTypes: readonly SqlTypeName[];
}

// Put<A>: Write a TypeScript value to SQL parameter
interface Put<A> {
  readonly put: (value: A) => unknown;
  readonly sqlType: SqlTypeName;
}
```

### Meta — Bidirectional Column Mapping

```typescript
import { Meta } from "@typesugar/sql";

// Meta<A> reads and writes a column
interface Meta<A> extends Get<A>, Put<A> {}
```

You can pass a `Meta` wherever a `Get` or a `Put` is asked for.

### Built-in Primitive Instances

```typescript
import {
  // Meta instances (Get + Put)
  Meta,

  // Individual Get/Put for finer control
  Get,
  Put,
} from "@typesugar/sql";

// Primitive Meta instances
Meta.string; // TEXT, VARCHAR, CHAR
Meta.number; // NUMERIC, REAL, DOUBLE PRECISION (int8 strings beyond 2^53 throw: use Meta.bigint)
Meta.int; // INTEGER, INT (truncates to integer)
Meta.bigint; // BIGINT
Meta.boolean; // BOOLEAN
Meta.date; // TIMESTAMP, TIMESTAMPTZ
Meta.dateOnly; // DATE; writes the calendar day of a UTC-midnight or local-midnight Date
Meta.uuid; // UUID
Meta.json; // JSON, JSONB, parsed by the driver or as text (a parsed string like "123" is read as JSON again)
Meta.buffer; // BYTEA

// Combinators
Meta.nullable(Meta.string); // string | null
Meta.optional(Meta.string); // string | undefined
Meta.array(Meta.int); // number[]
Meta.jsonAs<MyType>(); // Typed JSON
Meta.imap(Meta.string, parse, serialize); // Transform both directions
```

With the transformer, `summon<Get<string>>()` gives `Get.string`, and a parameter `get: Get<A> = implicit()` is filled in. That works for `string`, `number`, `bigint`, `boolean`, `Date` and `Buffer`, and for arrays of these. In three cases you have to help:

- **`int`, `dateOnly`, `uuid` and `json` are never chosen for you.** `Get.int` is for `number`, as `Get.number` is, and only one can be the default; `Get.json` is for `unknown`. Pass the one you want: `Read.column("age", Get.int)`.
- **Your own instance for one of the six types, such as a `Get<string>` that trims, is only used in the file that declares it.** In another file that imports `Get`, pass it by hand. If you import it by name and don't pass it, you get an error (TS9052). If you only write `import "./mine.js"`, `Get.string` is used and nothing tells you.
- **For a `Buffer` value, say `Buffer` at the call.** `Buffer.from`, `Buffer.alloc` and `readFileSync` give a `Buffer<ArrayBuffer>`, which TypeScript treats as another type. With `function bind<A>(value: A, put: Put<A> = implicit())`, write `bind<Buffer>(bytes)`; `bind(bytes)` is an error.

### Get/Put Combinators

```typescript
// Get combinators (covariant functor)
Get.map(Get.string, (s) => s.toUpperCase()); // Transform output
Get.nullable(Get.int); // Handle NULL
Get.optional(Get.int); // NULL → undefined
Get.array(Get.string); // Array of elements (a NULL element throws)
Get.array(Get.nullable(Get.int)); // (number | null)[] — positions preserved

// Put combinators (contravariant functor)
Put.contramap(Put.string, (id: UserId) => id.value); // Transform input
Put.nullable(Put.int); // Allow null
Put.optional(Put.int); // Allow undefined
Put.array(Put.string); // Array of elements
```

### Read/Write — Row-Level Mapping

```typescript
import { Read, Write, Codec } from "@typesugar/sql";

// Read<A>: Read an entire result row as type A
interface Read<A> {
  readonly read: (row: SqlRow) => A | null;
  readonly unsafeRead: (row: SqlRow) => A;
  readonly columns: readonly string[];
}

// Write<A>: Write a TypeScript object to SQL parameters
interface Write<A> {
  readonly write: (value: A) => readonly unknown[];
  readonly columns: readonly string[];
}

// Codec<A>: Combined Read + Write
interface Codec<A> extends Read<A>, Write<A> {}
```

### Read/Write Combinators

```typescript
// Read combinators
Read.map(User.Read, (user) => ({ ...user, displayName: user.name }));
Read.product(User.Read, Profile.Read); // Read<[User, Profile]>
Read.tuple(User.Read, Profile.Read, Settings.Read); // Read<[User, Profile, Settings]>
Read.optional(User.Read); // Read<User | undefined>
Read.column("name", Get.string); // Read single column

// Write combinators
Write.contramap(User.Write, (dto: UserDTO) => toUser(dto));
Write.product(User.Write, Profile.Write); // Write<[User, Profile]>
Write.tuple(User.Write, Profile.Write, Settings.Write); // Write<[User, Profile, Settings]>

// Codec combinators
Codec.fromReadWrite(User.Read, User.Write);
Codec.imap(User.Codec, toDTO, fromDTO);
```

### Auto-Derivation with @derive

With the transformer, `@derive` writes the instances of a row type:

```typescript
import { Read, Write, Codec, ConnectionIO, sql$ } from "@typesugar/sql";

/** @derive(Read, Write, Codec) */
interface User {
  id: number;
  name: string;
  createdAt: Date | null;
  /** @column("email_address") */
  email: string;
}

User.Read.columns; // ["id", "name", "created_at", "email_address"]
User.Write.write(user); // the values, in that order
ConnectionIO.query(sql$<User>`SELECT * FROM users`.toQuery(), User.Codec);
```

Derive only what you use. `User.Codec` reads and writes, and can be passed wherever a `Read<User>` or a `Write<User>` is asked for. `summon<Read<User>>()` and `= implicit()` find `User.Read` but not `User.Codec`, so derive `Read` too if you use those.

A field's column is its name in snake case, or what its `@column` tag says.

**Each field needs a `Get` to be read and a `Put` to be written.** sql has them for `string`, `number`, `bigint` and `boolean`, which covers literals, enums and brands of these, and for `Date` and `Buffer`. `T | null`, `T | undefined` and `T[]` use the instance for `T`. For a type of your own, declare them with an `@impl` tag, above the type that is derived or in a file that it imports:

```typescript
class Money {
  constructor(readonly cents: number) {}
}

/** @impl */
export const metaMoney: Meta<Money> = Meta.imap(
  Meta.number,
  (cents) => new Money(cents),
  (money) => money.cents
);

/** @derive(Read, Write) */
interface Order {
  id: number;
  price: Money;
  discount: Money | null;
}
```

A field without an instance is an error (TS9106) that names the type. A `Meta` is used only where there is no `Get` or `Put`, and for these there always is one:

- **A `Date`, or another type that sql reads itself.** For your own format, declare a `Get<Date>` and a `Put<Date>` in the file with the `@derive`.
- **An array.** `Get.array` is used for a `Tag[]`, and needs a `Get<Tag>` or a `Meta<Tag>`. To store the whole list as JSON, declare a `Get<Tag[]>` and a `Put<Tag[]>`.

`@derive` is for a type with fields, and not for a generic one. For one use of a generic type, declare the instance, with [`derived`](/guides/derive#types-you-dont-own) from `typesugar`: `/** @impl */ export const readPage: Read<Page<string>> = derived<Read<Page<string>>>();`.

### Without the transformer

`deriveRead`, `deriveWrite` and `deriveCodec` make the same instances from a column for each field:

```typescript
import { deriveCodec, Meta } from "@typesugar/sql";

const userCodec = deriveCodec<User>({
  id: { meta: Meta.int },
  name: { meta: Meta.string },
  createdAt: { meta: Meta.nullable(Meta.date) },
  email: { meta: Meta.string, column: "email_address" },
});
```

### Meta for Column Types (newtypes)

A `@derive` reads and writes a branded type as the primitive that it is made of. To check or convert the value, or to use the type without a `@derive`, build a `Meta` for it with `imap`:

```typescript
type UserId = string & { readonly _brand: "UserId" };

const UserIdMeta = Meta.imap(
  Meta.string,
  (s: string) => s as UserId, // string → UserId
  (id: UserId) => id as string // UserId → string
);
```

### Column Name Transformation

```typescript
import { toSnakeCase } from "@typesugar/sql";

// Automatically convert camelCase fields to snake_case columns
toSnakeCase("createdAt"); // "created_at"
toSnakeCase("userId"); // "user_id"
toSnakeCase("firstName"); // "first_name"
// A run of capitals is one word
toSnakeCase("userID"); // "user_id"
toSnakeCase("HTMLParser"); // "html_parser"
// ...and so is a plural one
toSnakeCase("userIDs"); // "user_ids"
toSnakeCase("imageURLs"); // "image_urls"
```

## ConnectionIO — Pure Database Operations

`ConnectionIO<A>` is a free monad describing database operations. It separates the **description** of what to do from **execution**, enabling pure functional database code.

### Why ConnectionIO?

- **Pure functions** — Database operations are referentially transparent
- **Composable** — Chain operations with `map`, `flatMap`, `zip`
- **Testable** — Mock the interpreter, not the database
- **Resource-safe** — Connection handling is automatic
- **Transaction-safe** — Compose operations, run atomically

A minimal example:

```typescript
const getUser = (id: number): ConnectionIO<User | null> =>
  ConnectionIO.query(sql`SELECT * FROM users WHERE id = ${id}`.toQuery<User>(), User.Read);

// Compose operations
const program = createUser("Alice", "alice@example.com").flatMap((id) => getUser(id));

// Execute with a transactor
const transactor = Transactor.fromPool(new pg.Pool());
const result = await transactor.run(program);
```

Programs are interpreted with an explicit continuation stack, so long chains built with
`flatMap`, `sequence`, `traverse` or `unfold` run in constant JS stack.

### Basic Operations

```typescript
import { ConnectionIO } from "@typesugar/sql";

// Lift a pure value
const pure = ConnectionIO.pure(42);

// Unit (void) value
const unit = ConnectionIO.unit;

// Delay a computation
const delayed = ConnectionIO.delay(() => expensiveComputation());

// Lift an async operation
const async = ConnectionIO.async(() => fetchFromExternalAPI());
```

### Query Operations

```typescript
// Query returning single result (or null). The Read argument is optional: without
// one, the query's own decoder (from .to()/.map()) is used, or the raw rows are returned.
const findOne = ConnectionIO.query(
  sql$<User>`SELECT * FROM users WHERE id = ${id}`.toQuery(),
  User.Read
);
// ConnectionIO<User | null>

// Untyped fragments work too
const findOne2 = ConnectionIO.query(
  sql`SELECT * FROM users WHERE id = ${id}`.toQuery<User>(),
  User.Read
);

// Query returning multiple results
const findAll = ConnectionIO.queryMany(
  sql$<User>`SELECT * FROM users WHERE active = ${true}`.toQuery(),
  User.Read
);
// ConnectionIO<User[]>

// Execute an update (returns affected row count)
const update = ConnectionIO.execute(
  sql$`UPDATE users SET name = ${"Bob"} WHERE id = ${1}`.toUpdate()
);
// ConnectionIO<number>

// Execute with generated keys returned
const insert = ConnectionIO.executeWithKeys(
  sql$`INSERT INTO users (name, email) VALUES (${"Alice"}, ${"a@example.com"})`.toUpdate(),
  ["id", "created_at"]
);
// ConnectionIO<{ id: unknown; created_at: unknown }[]>

// Raw SQL execution
const raw = ConnectionIO.raw("SELECT * FROM users WHERE id = $1", [userId]);
// ConnectionIO<SqlRow[]>
```

### Monad Operations

```typescript
// map — Transform the result
const program = ConnectionIO.query(findUserQuery, User.Read).map(
  (user) => user?.name ?? "Anonymous"
);
// ConnectionIO<string>

// flatMap — Chain operations
const program = ConnectionIO.query(findUserQuery, User.Read).flatMap((user) =>
  user
    ? ConnectionIO.pure(user)
    : ConnectionIO.execute(createDefaultUser).flatMap(() =>
        ConnectionIO.query(findUserQuery, User.Read)
      )
);
// ConnectionIO<User | null>

// chain — Alias for flatMap
const program = findUser(id).chain((user) => updateLastLogin(user.id));

// andThen — Sequence, ignoring first result
const program = logAccess(userId).andThen(findUser(userId));
```

### Do-Notation

When each step uses the result of the one before, a [`seq:` block](./do-notation.md) reads better
than nested `flatMap` calls. The package exports the `FlatMap` instance it needs, so the file only
has to turn the syntax on:

```typescript
import "typesugar/required";
import "@typesugar/std/syntax/do";
import { sql, ConnectionIO } from "@typesugar/sql";

const balance = (id: number) =>
  ConnectionIO.query(
    sql`SELECT balance FROM accounts WHERE id = ${id}`.toQuery<{ balance: number }>()
  );
const add = (id: number, n: number) =>
  ConnectionIO.execute(
    sql`UPDATE accounts SET balance = balance + ${n} WHERE id = ${id}`.toUpdate()
  );

// Move up to `amount`, but no more than the account holds
const transfer = (from: number, to: number, amount: number): ConnectionIO<number> =>
  seq: {
    row << balance(from);
    taken << add(from, -Math.min(amount, row!.balance));
    given << add(to, Math.min(amount, row!.balance));
  }
  yield: {
    taken + given;
  }

await transactor.transact(transfer(1, 2, 50));
```

### Applicative Operations

```typescript
// zip — Combine two operations, keeping both results
const program = findUser(userId).zip(findProfile(userId));
// ConnectionIO<[User | null, Profile | null]>

// zipLeft — Combine, keeping left result
const program = findUser(userId).zipLeft(logAccess(userId));
// ConnectionIO<User | null>

// zipRight — Combine, keeping right result
const program = logAccess(userId).zipRight(findUser(userId));
// ConnectionIO<User | null>

// ap — Applicative apply: fa.ap(ff) applies the function in ff to the value in fa
const program = findUser(userId).ap(ConnectionIO.pure((u: User | null) => u?.name));
// ConnectionIO<string | undefined>
```

### Error Handling

```typescript
import { ConnectionIO, type Either, Left, Right } from "@typesugar/sql";

// attempt — Catch errors as Either
const safe = riskyOperation.attempt();
// ConnectionIO<Either<Error, Result>>

// handleError — Recover from errors
const withFallback = riskyOperation.handleError((err) => {
  console.error("Operation failed:", err);
  return ConnectionIO.pure(defaultValue);
});
// ConnectionIO<Result>

// orElse — Simple fallback
const withDefault = riskyOperation.orElse(ConnectionIO.pure(defaultValue));
// ConnectionIO<Result>
```

### Transaction Control

```typescript
// transact — Run in a transaction
const atomicProgram = ConnectionIO.execute(debitAccount)
  .flatMap(() => ConnectionIO.execute(creditAccount))
  .transact();
// If either fails, both are rolled back
```

The program's own error is what you catch. If the rollback fails too, that second error is on
it as `rollbackError`.

#### Nested transactions

A `transact()` inside another transaction does not start a second one: it is a savepoint in the
first. When the inner one fails and the outer program handles the error, only the inner work is
undone, and the outer transaction carries on and can commit. If the error is not handled,
everything is rolled back.

**To handle a statement's error inside a transaction, put `transact()` around that statement:**

```typescript
const program = ConnectionIO.execute(addOrder).flatMap(() =>
  ConnectionIO.execute(addTag).transact().attempt()
);
await transactor.transact(program); // the order is kept, with or without the tag
```

Without it, the error may have ended the whole transaction in the database. Postgres does that for
every error, and then `transactor.transact` fails, with the statement's error as the `cause`. MySQL
does it for a deadlock and SQLite for `INSERT OR ROLLBACK`, and there the statements after the
error are kept on their own.

### Queries from Kysely and Drizzle

`fromQueryable` puts a query that another library has built into a program. It runs on the
program's own connection, so it is part of the same transaction:

```typescript
import { ConnectionIO } from "@typesugar/sql";
import "@typesugar/sql/kysely";

const adults = db.selectFrom("users").select(["id", "name"]).where("age", ">", 18);

const program = ConnectionIO.fromQueryable(adults.compile()).flatMap((rows) =>
  ConnectionIO.execute(audit(rows.length))
);
```

See [Queryable](#queryable-queries-from-other-libraries) for Drizzle and for other libraries.

### Combinators

```typescript
import { sequence, traverse, when, whenA, unfold } from "@typesugar/sql";

// sequence — Run multiple operations, collect results
const programs = [findUser(1), findUser(2), findUser(3)];
const all = sequence(programs);
// ConnectionIO<(User | null)[]>

// traverse — Map then sequence
const userIds = [1, 2, 3];
const users = traverse(userIds, (id) => findUser(id));
// ConnectionIO<(User | null)[]>

// when — Conditional execution (void result)
const maybeLog = when(shouldLog, logAccess(userId));
// ConnectionIO<void>

// whenA — Conditional execution (with result)
const maybeUser = whenA(shouldFetch, findUser(userId));
// ConnectionIO<User | null>

// unfold — Loop with accumulator (queryMany: each step needs the page's rows)
const paginate = unfold(0, (page: number) =>
  ConnectionIO.queryMany(getPage(page), PageRead).map((results): [number, Page[]] | null =>
    results.length > 0 ? [page + 1, results] : null
  )
);
// ConnectionIO<Page[][]>
```

## Transactor — Execute ConnectionIO Programs

The `Transactor` interprets `ConnectionIO` programs against an actual database.

### Creating a Transactor

Pass your driver's own pool or client, and import the driver's entry. The entry has the instances that
say how to run a statement and which [dialect](#dialects-and-identifiers) the database reads, and the
transformer passes the right one, so there is no adapter to write:

```typescript
import pg from "pg";
import { Transactor } from "@typesugar/sql";
import "@typesugar/sql/pg";

const transactor = Transactor.fromPool(new pg.Pool());
```

There is an entry for each of these drivers:

| Driver           | Import from                     | `fromPool`    | `fromConnection`                                    |
| ---------------- | ------------------------------- | ------------- | --------------------------------------------------- |
| `pg`             | `@typesugar/sql/pg`             | `pgPool()`    | `pgClient()`, also for a client taken from a pool   |
| `mysql2/promise` | `@typesugar/sql/mysql2`         | `mysqlPool()` | `mysqlConnection()`, also for one taken from a pool |
| `better-sqlite3` | `@typesugar/sql/better-sqlite3` |               | `betterSqlite3()`                                   |
| `node:sqlite`    | `@typesugar/sql/node-sqlite`    |               | `nodeSqlite()` (Node 22.16 or later)                |
| PGlite           | `@typesugar/sql/pglite`         |               | `pglite()`                                          |

The last two columns name the instances. They are also for a class of your own that extends the driver's,
and for a client from `PGlite.create()`, whose type also has PGlite's extensions.

**Without the transformer, pass the instance yourself**, from the last two columns, as the second argument:
`Transactor.fromPool(new pg.Pool(), pgPool())`, with `pgPool` from `@typesugar/sql/pg`. TypeScript alone doesn't
report a missing instance: the call throws when it runs, and the error says what to pass.

Drivers are optional peer dependencies: install the one you use. `mysql2` has to be 3.24.0
or later, because earlier versions send the number in `LIMIT ${n}` in a form that MySQL 8 refuses. Its
instances have been tested with the driver, but not yet on a MySQL server.

Without the entry's import, the call is an error ([TS9001](/errors/TS9001)). A pool passed to
`fromConnection` is one too, because statements in a transaction could then run on different connections.

<!-- remove-in 0.7.0: "isn't reported, and throws when it runs"; without DbConnection's overloads it is TS9018 -->

The instance goes into a call. To give the function to other code, write one that calls it:
`(pool: Pool) => Transactor.fromPool(pool)`. `Transactor.fromPool` or `Transactor.fromConnection` itself,
where a function that takes only the pool or client is wanted, isn't reported, and throws when it runs.

**`fromPool`** gives each program a connection of its own, from its first statement to its last. If
a `BEGIN` or `ROLLBACK` fails, the connection is closed, not given back.

**`fromConnection`** runs every program on one connection, one after the other, however many you
start at once:

```typescript
import Database from "better-sqlite3";
import "@typesugar/sql/better-sqlite3";

const transactor = Transactor.fromConnection(new Database("app.db"));
```

::: warning
On `fromConnection`, a program that waits for another program on the same connection waits
forever: `ConnectionIO.async(() => transactor.run(other))`. Chain the two with `flatMap` instead.
:::

Open a transaction with `transact`, not with `raw("BEGIN")`: the `Transactor` doesn't see that one,
and the next program on the connection would run inside it.

SQLite has no booleans or dates. Its instances send `true` as `1`, `false` as `0`, and a `Date`
as its ISO text; `Meta.boolean` and `Meta.date` read them back. They refuse an array or an object:
send JSON text, with `Put.json.put(value)`.

### Running Programs

```typescript
// run — Execute without transaction
const user = await transactor.run(findUser(userId));

// transact — Execute in a transaction (auto-rollback on error)
const result = await transactor.transact(
  ConnectionIO.execute(debitAccount).flatMap(() => ConnectionIO.execute(creditAccount))
);
```

### Another Driver, or a Test Double

For a driver that isn't in the table, write the instances. This is all of it for `postgres`
(postgres.js):

```typescript
import type { ReservedSql, Sql } from "postgres";
import { postgres, type Connection, type ConnectionPool } from "@typesugar/sql";

/** @impl */
export const reserved: Connection<ReservedSql> = {
  dialect: postgres,
  run: async (client, sql, params) => {
    const result = await client.unsafe(sql, [...params] as never[]);
    if (sql === "COMMIT" && result.command === "ROLLBACK") throw new Error("Rolled back instead");
    return { rows: [...result], rowCount: result.count ?? 0 };
  },
};

/** @impl */
export const postgresJs: ConnectionPool<Sql> = {
  acquire: async (pool) => {
    const connection = await pool.reserve();
    return { connection, instance: reserved, release: () => connection.release() };
  },
};
```

The `@impl` tags are what the transformer finds them by, in every file that imports this one.

A constant is for that type only. For the classes that extend it too, write [a function with a
bound](./typeclasses.md#generic-instances), as the entries do:
`export function reserved<C extends ReservedSql>(): Connection<C>`. That is also how to use an instance of
your own in place of an entry's: for a class that extends the driver's, and for `PGlite.create()`, the entry's
function goes before a constant for the driver's own type.

- `run` takes one statement and the values for its placeholders, and returns the result or a
  promise of it. `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` and `SELECT 1` go through it too, so every statement
  must reach the same database session. If the database opens a transaction with another statement,
  give that as `begin`. When `sql` holds several statements, run them all or fail.
- A `COMMIT` must fail if the database rolled back instead, as Postgres does after an error that the
  program didn't see. The driver's result may say so, as above.
- `release` is called with `true` when a transaction may still be open on the connection. If the
  driver can close one connection, do that then, rather than lend it again.

In a unit test the client can be any object, such as the rows to answer with:

```typescript
import { postgres, type Connection, type SqlRow } from "@typesugar/sql";

const canned: Connection<SqlRow[]> = {
  dialect: postgres,
  run: (rows) => ({ rows, rowCount: rows.length }),
};
const transactor = Transactor.fromConnection([{ id: 1, name: "Alice" }], canned);
```

### From `DbConnection`

<!-- remove-in 0.7.0: this section -->

`DbConnection`, the adapter that you used to write yourself, is deprecated and goes in typesugar 0.7.0,
with `DbConnectionPool`, `TransactorOptions` and `new Transactor(...)`. Until then they work as before.
If a call reports one as TS9001, declare the value as `DbConnection` or `DbConnectionPool`; that also
shows what a wrong adapter is missing.

Until then, a pool of your own class whose methods return `any` is also taken for a `DbConnectionPool`, even if
its `ConnectionPool` instance is in scope. Pass the instance: `Transactor.fromPool(pool, myPool)`.

| Before                                               | Now                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| `Transactor.fromPool(adapter)`                       | `Transactor.fromPool(pool)`, with `import "@typesugar/sql/pg"`       |
| `Transactor.fromConnection(adapter)`                 | `Transactor.fromConnection(client)`, with the same import            |
| `Transactor.fromPool(adapter, { dialect: "mysql" })` | `Transactor.fromPool(pool)`, with `import "@typesugar/sql/mysql2"`   |
| `new Transactor(acquire, release)`                   | `Transactor.fromPool(pool)`, with your own `ConnectionPool` instance |

## Queryable: Queries from Other Libraries

`Queryable<Q>` gives the SQL of a query that another library has built. The `Transactor` runs it:

```typescript
interface Queryable<Q> {
  toSql(query: Q): { readonly sql: string; readonly params: readonly unknown[] };
}
```

| Library | Import from              | Query to pass     | Instance        |
| ------- | ------------------------ | ----------------- | --------------- |
| Kysely  | `@typesugar/sql/kysely`  | `query.compile()` | `kyselyQuery()` |
| Drizzle | `@typesugar/sql/drizzle` | `query.toSQL()`   | `drizzleQuery`  |

```typescript
import { ConnectionIO, type SqlRow } from "@typesugar/sql";
import "@typesugar/sql/drizzle";

const query = db.select({ id: users.id, name: users.name }).from(users);
const findUsers = ConnectionIO.fromQueryable(query.toSQL());
// ConnectionIO<SqlRow[]>
```

Without the transformer, pass the instance as the second argument.

What differs from running the query with the library itself:

- **The rows are as the driver gives them**, objects by column name. Kysely's plugins change the query
  but not its result.
- **Their type is `SqlRow[]`.** Decode them with a `Read`, as in
  `.map((rows) => rows.map(User.Read.unsafeRead))`.
- **A statement without `RETURNING` gives `[]`**, not the number of rows it changed.

Build the query for the database that the `Transactor` runs on: its placeholders are sent as they are.

With Drizzle the first of these matters more, because Drizzle converts between the database and your code:

- **Names.** Columns have their database names: `full_name`, not `fullName`. Of two with one name, one is
  lost, as in a join, or `min(a.x)` beside `min(b.x)` in Postgres. Name them in the SQL: `min(a.x).as("lo")`.
- **Values.** They are written as Drizzle does and read as the driver does. So a `timestamp()` in Postgres,
  and a `timestamp()` or `datetime()` in MySQL, comes back as **the wrong time** unless the process runs in
  UTC. In Postgres use `timestamp({ withTimezone: true })`; for MySQL, give the mysql2 pool `timezone: "Z"`.
  A column's `mode` isn't applied: in SQLite, `mode: "timestamp"` gives a number of seconds, which `Get.date`
  takes for milliseconds.
- **`sql.placeholder(…)`** isn't filled in, so the program fails. Put the value itself in the query.
- **`db.query.….findMany()`** gives nested rows as JSON arrays, by position. Run those with Drizzle.

### Another Library

Write the instance:

```typescript
import type { Knex } from "knex";
import type { Queryable } from "@typesugar/sql";

/** @impl */
export function knexQuery<R extends {}, T>(): Queryable<Knex.QueryBuilder<R, T>> {
  return {
    toSql(query) {
      const { sql, bindings } = query.toSQL().toNative();
      return { sql, params: bindings };
    },
  };
}
```

It is a function because the builder's type has parameters, which differ from query to query.

<!-- remove-in 0.7.0: this paragraph -->

An instance that runs the query itself, made with `QueryableCompanion.make(execute)`, is deprecated
and goes in typesugar 0.7.0.

## Using Fragments with Query Builders

To run a typesugar fragment through another library, hand over its SQL text
**and** its parameters: `fragment.text` (Postgres `$n` placeholders, or
`fragment.render("mysql")` for `?`) and `fragment.values`. Kysely's and
Drizzle's `sql.raw(...)` take a single string, so they would drop the
parameters and leave the placeholders unbound; use an API that takes text plus
parameters instead (for Kysely, `CompiledQuery.raw(text, parameters)`).

## Macro Features

When used with the typesugar transformer, additional compile-time features are available.

### SQL Syntax Validation

```typescript
// Compile-time warning: "SQL warning: Unbalanced parentheses"
const bad = sql`SELECT * FROM users WHERE (id = ${1}`;
```

The checks cover `sql` and `sql$`, skip string literals and comments, and are warnings, not
errors. They are syntactic only (for example,
`` sql`DELETE FROM users` `` gets no diagnostic).

### Type Inference

```typescript
// Parameter types inferred from expressions
const query = sql$`SELECT * FROM users WHERE id = ${userId} AND name = ${name}`;
// If userId: number, name: string
// => TypedFragment<[number, string], SqlRow>
```

## Runtime Model

`ConnectionIO` programs are data: `map`, `flatMap` and the other combinators
build a tree of operations, which the `Transactor` interprets at runtime. The
transformer does not specialize or inline them, so there is a small runtime
cost per step, the same as any free-monad library.

## API Quick Reference

### Fragment Building

| Function            | Description                              |
| ------------------- | ---------------------------------------- |
| `` sql`...` ``      | Basic SQL fragment                       |
| `` sql$`...` ``     | Typed SQL fragment (macro)               |
| `` sql$<R>`...` ``  | Typed fragment with explicit result type |
| `Fragment.ident(n)` | Quoted identifier (dialect-aware)        |

### TypedFragment Combinators

| Function                         | Description                    |
| -------------------------------- | ------------------------------ |
| `emptyTyped`                     | Empty fragment                 |
| `andTyped(...frags)`             | Join with AND, parenthesised   |
| `orTyped(...frags)`              | Join with OR                   |
| `commasTyped(...frags)`          | Join with commas               |
| `intercalateTyped(sep, frags)`   | Join with custom separator     |
| `inListTyped(col, values)`       | IN clause                      |
| `valuesTyped(write, value)`      | Single VALUES row              |
| `valuesManyTyped(write, values)` | Multiple VALUES rows           |
| `setTyped(write, partial)`       | SET clause (present fields)    |
| `whenTyped(cond, frag)`          | Conditional fragment           |
| `whereAndTyped(...frags)`        | WHERE with AND (filters nulls) |

### ConnectionIO Constructors

| Function                                | Description            |
| --------------------------------------- | ---------------------- |
| `ConnectionIO.pure(a)`                  | Lift a value           |
| `ConnectionIO.unit`                     | Void value             |
| `ConnectionIO.delay(f)`                 | Delayed computation    |
| `ConnectionIO.async(f)`                 | Async computation      |
| `ConnectionIO.query(q, read?)`          | Single result query    |
| `ConnectionIO.queryMany(q, read?)`      | Multiple results query |
| `ConnectionIO.execute(update)`          | Execute update         |
| `ConnectionIO.executeWithKeys(u, cols)` | Update with RETURNING  |
| `ConnectionIO.raw(sql, params)`         | Raw SQL                |
| `ConnectionIO.fromQueryable(q)`         | Kysely, Drizzle query  |

### ConnectionIO Methods

| Method              | Description         |
| ------------------- | ------------------- |
| `.map(f)`           | Transform result    |
| `.flatMap(f)`       | Chain operations    |
| `.chain(f)`         | Alias for flatMap   |
| `.andThen(next)`    | Sequence            |
| `.zip(other)`       | Combine results     |
| `.zipLeft(other)`   | Combine, keep left  |
| `.zipRight(other)`  | Combine, keep right |
| `.ap(fab)`          | Applicative apply   |
| `.attempt()`        | Catch as Either     |
| `.handleError(f)`   | Error recovery      |
| `.orElse(fallback)` | Simple fallback     |
| `.transact()`       | Run in transaction  |

### Typeclass Instances

| Instance        | Type      | SQL Types              |
| --------------- | --------- | ---------------------- |
| `Meta.string`   | `string`  | TEXT, VARCHAR, CHAR    |
| `Meta.number`   | `number`  | NUMERIC, REAL, etc.    |
| `Meta.int`      | `number`  | INTEGER, INT           |
| `Meta.bigint`   | `bigint`  | BIGINT                 |
| `Meta.boolean`  | `boolean` | BOOLEAN                |
| `Meta.date`     | `Date`    | TIMESTAMP, TIMESTAMPTZ |
| `Meta.dateOnly` | `Date`    | DATE                   |
| `Meta.uuid`     | `string`  | UUID                   |
| `Meta.json`     | `unknown` | JSON, JSONB            |
| `Meta.buffer`   | `Buffer`  | BYTEA                  |

### Typeclass Combinators

| Combinator              | Description             |
| ----------------------- | ----------------------- |
| `Meta.nullable(m)`      | Allow NULL              |
| `Meta.optional(m)`      | NULL → undefined        |
| `Meta.array(m)`         | Array type              |
| `Meta.imap(m, f, g)`    | Bidirectional transform |
| `Meta.jsonAs<T>()`      | Typed JSON              |
| `Get.map(g, f)`         | Transform output        |
| `Put.contramap(p, f)`   | Transform input         |
| `Read.map(r, f)`        | Transform row           |
| `Read.product(r1, r2)`  | Combine reads           |
| `Read.tuple(...rs)`     | Multi-read              |
| `Write.contramap(w, f)` | Transform input         |
| `Write.product(w1, w2)` | Combine writes          |
| `Write.tuple(...ws)`    | Multi-write             |

## Learn More

- [API Reference](/reference/packages#sql)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/sql)
