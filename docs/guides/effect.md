# Effect-TS Integration

Zero-boilerplate services, automatic layer wiring, and compile-time optimization for Effect-TS — with compile-time errors for missing layers and dependency cycles.

## Why Use @typesugar/effect?

Effect-TS provides structured concurrency, typed errors, and dependency injection. `@typesugar/effect` makes it easier to use and faster at runtime:

- **`@service`** — Define services without `Context.Tag` boilerplate
- **`layer<Service, [Requires]>(…)`** — Declare dependencies; the compiler wires them
- **`layerMake` / `resolveLayer`** — ZIO-style layer composition with clear errors when something's missing
- **`@compiled`** _(experimental)_ — Eliminate generator overhead in `Effect.gen` at compile time
- **`specializeSchema`** _(experimental)_ — Compile Effect Schema to direct validation
- **Typeclass instances** — `+`, `<` and `===` on `BigDecimal`, `Duration` and `DateTime`, `seq:` over `Option`, `Either`, `Stream` and `STM`, and `union`, `filterEntries` and others on `HashSet`, `HashMap` and `Chunk`

Effect's abstractions are powerful but have overhead:

| Abstraction        | Runtime Cost                                          |
| ------------------ | ----------------------------------------------------- |
| `Effect.gen`       | Generator protocol: iterator objects, `.next()` calls |
| Schema combinators | Tree walk for every validation                        |

`@typesugar/effect` eliminates this overhead at compile time while preserving full fiber runtime semantics.

## Installation

```bash
npm install @typesugar/effect effect
# or
pnpm add @typesugar/effect effect
```

It works with Effect 3.11 and later releases of Effect 3.

**Build tooling required**: `@typesugar/effect` runs as a TypeScript compiler plugin. You'll need to configure the transformer in your build tool (Vite, esbuild, webpack) and the language service plugin for IDE support. For teams with existing build systems this is straightforward, but it's not zero-configuration.

## Quick Start

```typescript
import { service, layer, layerMake, compiled, specializeSchema } from "@typesugar/effect";
import { Effect, Schema } from "effect";

interface User {
  id: string;
  name: string;
}

// @service — one tag, you get the Tag and accessors
/** @service */
interface Database {
  query(sql: string): Effect.Effect<User[]>;
}

/** @service */
interface UserRepo {
  findById(id: string): Effect.Effect<User | undefined>;
}

// layer — declare what a layer provides and what it needs
const databaseLive = layer<Database>({
  query: (sql) => Effect.succeed([{ id: "1", name: "Ada" }]),
});

const userRepoLive = layer<UserRepo, [Database]>(
  Effect.gen(function* () {
    const db = yield* DatabaseTag; // the Tag @service generated
    return {
      findById: (id: string) =>
        Effect.map(db.query(`SELECT * FROM users WHERE id = '${id}'`), (rows) => rows[0]),
    };
  })
);

// layerMake — you list layers, typesugar composes them
const appLayer = layerMake<UserRepo | Database>(userRepoLive, databaseLive);

// @compiled — Effect.gen without generator overhead
class UserService {
  /** @compiled */
  getName(id: string) {
    return Effect.gen(function* () {
      const user = yield* UserRepo.findById(id);
      return user?.name ?? "unknown";
    });
  }
}

// specializeSchema — Schema validation compiled to direct type checks (schema written inline)
const validateUser = specializeSchema(Schema.Struct({ name: Schema.String, age: Schema.Number }));

const program = new UserService().getName("1");
Effect.runPromise(Effect.provide(program, appLayer)).then(console.log); // "Ada"
```

Check and build this with `--strict` (`typesugar check --strict`): `DatabaseTag` exists only once
`@service` has generated it, so plain `tsc` and the default check report it as missing. See
[Tags that `@service` generates](#service-layer-system).

A layer that needs another service gets it with `yield* <Service>Tag` inside `Effect.gen`. Inside a `seq:` block (with `import "@typesugar/effect/syntax/do"`) you can bind the Tag directly, even when `@service` generated it in the same file: `db << DatabaseTag` compiles to `Effect.flatMap(DatabaseTag, (db) => …)`.

When a layer is missing, you get a compile error naming it. Leaving `databaseLive` out of `layerMake` above gives:

```
error: [EFFECT001] No layer provides `Database`
  = note: required by userRepoLive
  = help: Add a layer providing Database to the layerMake<R>() arguments.
```

---

## Service & Layer System

The main value: define services and layers with minimal boilerplate, let the compiler handle wiring.

### `@service` — Zero-Boilerplate Services

```typescript
import { service } from "@typesugar/effect";
import { Data, Effect } from "effect";

class HttpError extends Data.TaggedError("HttpError")<{ cause: unknown }> {}

/** @service */
interface HttpClient {
  get(url: string): Effect.Effect<Response, HttpError>;
  post(url: string, body: unknown): Effect.Effect<Response, HttpError>;
}

// Generates:
// - export class HttpClientTag extends Context.Tag("my-app/src/http/HttpClient")<HttpClient, { readonly get: ...; readonly post: ... }>() {}
//   (the shape reuses your signatures as written: optional/rest params and method generics are kept)
// - an optional member of the interface, [HttpClient.ServiceKey], that names the service in types
// - export namespace HttpClient { Tag, get, post }  — accessors via Effect.serviceFunctionEffect
// `Context`/`Effect` are imported for you if the file doesn't already import them from "effect".
```

Provide the service with the Tag: `Effect.provideService(program, HttpClientTag, impl)` or
`Layer.succeed(HttpClientTag, impl)`. In types, the service is the interface: an Effect that uses it
is an `Effect.Effect<A, E, HttpClient>`, and its layer a `Layer.Layer<HttpClient>`. The generated
member keeps two services with the same members apart; no object needs it. A service that extends
another one also counts as that one in types, so TypeScript doesn't notice when only the base is
provided. A generic interface has one tag, whatever its type arguments, so a program has one `Store`,
not a `Store<User>` and a `Store<Order>`.

### `layer<Service, [Requires], Error>(…)` — Layers as Plain TypeScript

```typescript
import { layer } from "@typesugar/effect";

const request = (url: string, init?: RequestInit) =>
  Effect.tryPromise({ try: () => fetch(url, init), catch: (cause) => new HttpError({ cause }) });

const httpClientLive = layer<HttpClient>({
  get: (url) => request(url),
  post: (url, body) => request(url, { method: "POST", body: JSON.stringify(body) }),
});

const userRepoLive = layer<UserRepo, [Database]>(
  Effect.gen(function* () {
    const db = yield* DatabaseTag;
    return {
      findById: (id: string) =>
        Effect.map(db.query(`SELECT * FROM users WHERE id = '${id}'`), (rows) => rows[0]),
    };
  })
);
```

| Type argument | What it names                                                                    | Leave it out when             |
| ------------- | -------------------------------------------------------------------------------- | ----------------------------- |
| `Service`     | The service provided: an `@service` interface, or `typeof` a `Context.Tag`       | Never                         |
| `[Requires]`  | The services the implementation uses: `[Database, typeof Clock]`                 | It uses none                  |
| `Error`       | What building the layer can fail with: `layer<UserRepo, [Database], DbError>(…)` | The implementation can't fail |

The compiler checks that the names exist, that the implementation has the service's members, and that
no required service or error is left out.

| Implementation                                                                                  | Compiles to     |
| ----------------------------------------------------------------------------------------------- | --------------- |
| An object, another value that is not an Effect, or a service that is one (a `Ref`)              | `Layer.succeed` |
| An Effect that needs no `Scope`                                                                 | `Layer.effect`  |
| An Effect that needs a `Scope` (`Effect.acquireRelease`), or may: it uses a tag from `@service` | `Layer.scoped`  |

`Layer.scoped` releases what the Effect acquires when the layer is released. For an Effect that
acquires nothing it is the same as `Layer.effect`.

`resolveLayer` finds a layer when the call, possibly under a cast, is the whole value of a `const` at
the top level of a module. For `layer<Database>(…).pipe(…)`, use `layerMake`.

Name the services themselves in the call. In a generic function, `layer<S>(…)` or
`layer<UserRepo, [R]>(…)` with the function's own type parameter is an error: use `Layer.effect` there.

::: warning Tags that `@service` generates
Plain `tsc`, `typesugar check` and `typesugar build` check the code before `DatabaseTag` exists. They
report the name, and that the Effect's error and requirements are `unknown`. With `--strict`, `check`
and `build` check the expanded code, where the tag exists, and compare the Effect with the services
and the error you listed. With a `Context.Tag` you wrote, all of them pass.
:::

The layer is built on `HttpClient.Tag`, the tag in the namespace `@service` generates, reached through the name you wrote, so `layer<Http>(…)` after `import { HttpClient as Http }` works too. For a `Context.Tag` class or tag value you wrote yourself (`layer<typeof Clock>(…)`), it is built on that tag directly.

What a layer provides and requires is read from its type arguments, and services are matched through the type checker, by the declaration each name resolves to. A renamed import names the same service; two unrelated `Database` interfaces in different modules are two services, and each layer provides only its own.

The decorator `@layer(…)` was removed ([TS9232](/errors/TS9232)): TypeScript allows no decorator on a `const`.

Two tags are two services, even when they share a type: with `GenericTag<Pool>("Primary")` and
`GenericTag<Pool>("Replica")`, name the tag: `[typeof Primary]`, `resolveLayer<typeof Primary>()`.
`Pool` works too while only one tag has that type, and is an error when several do. A tag that is a
property of an object (`Tags.Clock`) can't be named: give it a const of its own,
`const Clock = Tags.Clock`, and name that.

### Layer Wiring — Two Approaches

Inspired by ZIO's `ZLayer.make`, `@typesugar/effect` offers two ways to compose layers.

#### `layerMake<R>(...)` — Explicit (ZIO-style)

List the layers explicitly, as `layer<…>(…)` consts or ordinary `Layer` values. The compiler resolves the dependency graph:

```typescript
import { layerMake } from "@typesugar/effect";

// You provide the ingredients, typesugar figures out the wiring
const appLayer = layerMake<UserRepo | HttpClient>(
  userRepoLive, // requires Database
  databaseLive, // no requirements
  httpClientLive // no requirements
);

// Compiles to (each layer is fed its dependencies with Layer.provideMerge,
// so transitive dependencies are wired and every service is in the output):
// userRepoLive.pipe(
//   Layer.provideMerge(httpClientLive.pipe(Layer.provideMerge(databaseLive)))
// )
```

Each missing dependency is a compile error:

```
error: [EFFECT001] No layer provides `Database`
  = note: required by userRepoLive
  = help: Add a layer providing Database to the layerMake<R>() arguments.
```

#### `resolveLayer<R>()` — Implicit (from the layers in scope)

The compiler finds the layers itself, among the `layer<…>(…)` consts declared in this file or imported into it:

```typescript
import { resolveLayer } from "@typesugar/effect";

declare const program: Effect.Effect<void, HttpError, UserRepo | HttpClient>;

// Automatically finds and composes all required layers:
const runnable = program.pipe(Effect.provide(resolveLayer<UserRepo | HttpClient>()));
```

A layer is a candidate only if this file can name it: it is declared here, or imported (under any
name; the composition uses the name you imported it as). If the only layer for a required service is
declared in a file you don't import, that is a compile error naming the layer and its file. A layer
declared in this file wins over imported ones for the same service, the way a local declaration
shadows an import. When several imported layers provide one service the composition needs (say
`prodLive` and `testLive`, both `layer<Database>(…)`), that is an [EFFECT003](../errors/EFFECT003.md)
error listing them: import only the one you want, or wire them explicitly with
`layerMake<R>(prodLive, ...)`.

#### Layer Dependency Resolution

`layerMake` and `resolveLayer` compose the layers in the order of their dependencies: a layer comes after the layers that it needs. Layers that need each other have no such order, which is an [EFFECT020](../errors/EFFECT020.md) error that names the cycle.

#### Debug Tree

Both approaches support `{ debug: true }` to emit the resolved wiring graph at compile time (like ZIO's `ZLayer.Debug.tree`):

```typescript
// See what the compiler resolved
const appLayer = layerMake<UserRepo | HttpClient>(userRepoLive, databaseLive, httpClientLive, {
  debug: true,
});

// Reports a compile-time warning:
// Layer Wiring Graph
//
// ◉ httpClientLive
// ◑ userRepoLive
// ╰─◉ databaseLive
```

You can also format a resolved graph yourself with `formatDebugTree()` from `@typesugar/effect/macros`.

#### When to Use Which

| Approach            | Best for                                                           |
| ------------------- | ------------------------------------------------------------------ |
| `layerMake<R>(...)` | Tests, app entry points, when you want to see exactly what's wired |
| `resolveLayer<R>()` | Large apps, rapid prototyping, when listing every layer is tedious |

---

## Zero-Cost Optimizations

### `@compiled` — Eliminate Generator Overhead

> **Experimental.** `@compiled`, `compileGen()` and `specializeSchema()`
> rewrite your code's structure; read the limits below before relying on them.

The `@compiled` tag, on a function, a method or a `const`, transforms `Effect.gen` calls into direct `flatMap` chains. Only
straight-line generator bodies are supported: top-level `const x = yield* e`, `yield* e`,
`return ...`, and ordinary statements (kept, in order). A `yield*` inside `if`/loops/`try` or an
expression, `this`/`arguments`, or a generator with parameters is a compile error and the
`Effect.gen` is left as written. The chain is wrapped in `Effect.suspend` so, like `Effect.gen`,
nothing runs until the Effect is executed.

```typescript
import { compiled } from "@typesugar/effect";

class UserService {
  /** @compiled */
  getWithPosts(id: string) {
    return Effect.gen(function* () {
      const user = yield* getUser(id);
      const posts = yield* getPosts(user.id);
      return { user, posts };
    });
  }
}

// Compiles to:
class UserService {
  getWithPosts(id: string) {
    return Effect.suspend(() =>
      Effect.flatMap(getUser(id), (user) =>
        Effect.map(getPosts(user.id), (posts) => ({ user, posts }))
      )
    );
  }
}
```

Or use `compileGen()` directly for expression-level compilation:

```typescript
import { compileGen } from "@typesugar/effect";

const program = compileGen(
  Effect.gen(function* () {
    const x = yield* getX();
    const y = yield* getY(x);
    return x + y;
  })
);
```

### `specializeSchema` — Compile-Time Validation

Generate specialized validators from Effect Schema at compile time:

```typescript
import { specializeSchema } from "@typesugar/effect";
import { Schema } from "effect";

// Generic combinator walk at runtime
const validateSlow = Schema.decodeUnknownSync(UserSchema);

// Direct field checks — the schema must be written INLINE so the macro can see it
const validateFast = specializeSchema(
  Schema.Struct({ id: Schema.String, name: Schema.String, age: Schema.Number })
);
// → (input: unknown) => typeof input === "object" && input !== null && !Array.isArray(input)
//      ? { "id": typeof input["id"] === "string" ? input["id"] : throw..., ... }
//      : throw...
```

Specialized checks are generated for `String`, `Number`, `Boolean`, `BigIntFromSelf`,
`SymbolFromSelf`, `Undefined`, `Null`, `Unknown`, `Struct` (identifier or quoted keys,
`optional(...)` fields), `Array`, `Tuple`, `NullOr` and `Literal(a, b, ...)`. Anything else —
`Schema.BigInt`/`Schema.Date` (transformations from string), `Union`, refinements, a schema
variable — is decoded with `Schema.decodeUnknownSync(<that sub-schema>)`, built once. Failures
throw a plain `Error` naming the path, not a `ParseError`.

`specializeSchemaUnsafe(schema, input)` decodes one value directly (the input expression is
evaluated once).

---

## Wiring Diagnostics

Layer wiring errors carry an `EFFECTnnn` code in the message (and a numeric `TS99xx` code for tooling).

### Missing Layers (EFFECT001)

`layerMake` and `resolveLayer` report one error per service no layer provides:

```
error: [EFFECT001] No layer provides `Database`
  = note: required by userRepoLive
  = help: Add a layer providing Database to the layerMake<R>() arguments.
```

### Layer Dependency Cycles (EFFECT020)

Circular dependencies are detected at compile time:

```
error: [EFFECT020] Circular layer dependency detected
  = note: Dependency cycle: A → B → A
```

### Planned

Error-handler completeness (EFFECT010, warning when `catchTag` handlers don't cover every error type), schema drift (EFFECT030, a schema out of sync with its type) and the other codes in the [table below](#diagnostics) are planned — not available yet. Their codes are reserved but the compiler does not report them.

---

## Testing

A service made by `@service` has an ordinary `Context.Tag`, so Effect's own layers replace it in a test:

```typescript
const TestUserRepo = Layer.succeed(UserRepoTag, {
  getUser: (id) => Effect.succeed({ id, name: "Test User" }),
});

const result = await Effect.runPromise(program.pipe(Effect.provide(TestUserRepo)));
```

`Layer.mock(UserRepoTag, { … })` (Effect 3.17) takes only the methods that the test needs; a call of
another one fails with an `UnimplementedError`. To check calls, pass your test runner's mock functions.

---

## Do-Notation

Enhanced do-notation with proper E/R type inference. One import is the whole setup:

```typescript
import "@typesugar/effect/syntax/do";
```

This activates the `seq:`/`par:` label syntax (PEP-052) AND brings the Effect `FlatMap`/`ParCombine` instances into scope — instance resolution is scope-based, so this marker replaces the old global registration. (It re-exports the std builtin instances too, so mixed Effect + Promise files need only this one import.) Error and requirement types accumulate correctly:

```typescript
seq: {
  user << getUserById(id); // Effect<User, NotFound, UserRepo>
  posts << getPosts(user.id); // Effect<Post[], DbError, PostRepo>
}
yield: ({ user, posts });

// Result: Effect<{ user, posts }, NotFound | DbError, UserRepo | PostRepo>
```

`par:` over Effect joins independent effects with `Effect.all`:

```typescript
par: {
  user << getUser(id);
  config << getConfig();
}
yield: ({ user, config });

// Compiles to:
// Effect.map(Effect.all([getUser(id), getConfig()]), ([user, config]) => ({ user, config }))
```

`seq:` works the same way over four more of Effect's types:

| Type     | A step takes      | It stops at      |
| -------- | ----------------- | ---------------- |
| `Option` | the value         | the first `None` |
| `Either` | the `Right` value | the first `Left` |
| `Stream` | each element      | a failure        |
| `STM`    | the step's result | a failure        |

```typescript
import "@typesugar/effect/syntax/do";
import { STM, TRef } from "effect";

const moveAll = (from: TRef.TRef<number>, to: TRef.TRef<number>) => seq: {
  amount << TRef.get(from);
  _ << TRef.set(from, 0);
  _ << TRef.update(to, (n) => n + amount);
}
yield: ({ amount });

// One transaction:
const program = STM.commit(moveAll(a, b));
```

The steps of one block are all of one type. The instance is chosen by the type's declaration, so
`import { Option as Maybe } from "effect"` works, and `Option` from `@typesugar/fp` keeps its own.

---

## Typeclass Instances

`@typesugar/effect` has instances of the [std typeclasses](./std-typeclasses.md) for three of Effect's
data types. Importing the package brings them into scope, and std's operator modules use them:

```typescript
import "@typesugar/effect";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import "@typesugar/std/syntax/numeric/ops";
import { BigDecimal, Duration } from "effect";

const price = BigDecimal.unsafeFromString("19.90");
const quantity = BigDecimal.unsafeFromString("3");

const total = price * quantity; // BigDecimal.multiply(price, quantity)
const isCheap = total < BigDecimal.fromBigInt(100n);

Duration.millis(1) === Duration.nanos(1000000n); // true
```

| Type                                         | Instances                                    |
| -------------------------------------------- | -------------------------------------------- |
| `BigDecimal`                                 | `Eq`, `Ord`, `Hash`, `Numeric`, `Fractional` |
| `Duration`                                   | `Eq`, `Ord`, `Hash`, `Semigroup`, `Monoid`   |
| `DateTime`, `DateTime.Utc`, `DateTime.Zoned` | `Eq`, `Ord`, `Hash`                          |

- `===` and `<` compare as Effect's `Equivalence` and `Order` do: by length for a `Duration`, by instant for
  a `DateTime`. `Equal.equals` also looks at how the value is stored, so it tells the two durations above apart,
  and an instant in UTC from the same instant in a time zone.
- `/` on `BigDecimal` throws a `RangeError` when the divisor is zero. Call `BigDecimal.divide` to get an
  `Option` instead.
- `@derive(Eq)` on a type with such a field uses the instance.

For code written against `@typesugar/fp`'s typeclasses, `summon<Monad<EffectOptionF>>()`,
`summon<Functor<ChunkF>>()` and `summon<Foldable<ChunkF>>()` find Effect's `Option` and `Chunk`.

### Collections

The functions of [`@typesugar/collections`](/reference/packages#collections) work on Effect's `HashSet`, `HashMap`
and `Chunk`. Install that package, and import `@typesugar/effect` for the instances:

```typescript
import "@typesugar/effect";
import { filterEntries, head, union } from "@typesugar/collections";
import { Chunk, HashMap, HashSet } from "effect";

union(HashSet.make(1, 2), HashSet.make(2, 3)); // a HashSet of 1, 2 and 3

const scores = HashMap.make(["ann", 3], ["bob", 5]);
filterEntries(scores, (name, score) => score > 4); // a HashMap with "bob"

head(Chunk.make(3, 1, 2)); // 3
```

| Type      | Instances                      |
| --------- | ------------------------------ |
| `HashSet` | `SetLike`, `PersistentSetLike` |
| `HashMap` | `MapLike`, `PersistentMapLike` |
| `Chunk`   | `Seq`                          |

Elements and keys are compared by Effect's `Equal`, as in Effect's own functions: two `Data.struct({ x: 1 })` are one
element, two `{ x: 1 }` are two. For one library alone, Effect's `HashSet.union` does the same job. These functions are for
code that takes any library's collection.

---

## Derive Macros

Auto-generate Effect implementations:

```typescript
import { EffectSchema, EffectEqual, EffectHash } from "@typesugar/effect";

/** @derive(EffectSchema) */
interface User {
  id: string;
  name: string;
  age: number;
}
// Generates: export const UserSchema = Schema.Struct({ ... })

/** @derive(EffectEqual, EffectHash) */
interface Point {
  x: number;
  y: number;
}
// Generates:
//   export const PointEqual = (self: Point, that: Point): boolean =>
//     Equal.equals(self["x"], that["x"]) && Equal.equals(self["y"], that["y"]);   // an Equivalence<Point>
//   export const PointHash = (self: Point): number =>
//     Hash.combine(Hash.hash(self["y"]))(Hash.combine(Hash.hash(self["x"]))(Hash.string("Point")));
```

Effect 3's `Equal`/`Hash` are interfaces a value implements on itself, not type-class instances,
so these derives produce an `Equivalence` and a hash function rather than `Equal.Equal<T>` objects.
`@derive(EffectSchema)` references other types' schemas via `Schema.suspend(() => XSchema)`, so
recursive types work. A union needs a field that tells its members apart: a required string literal with a
different value in each member, whatever its name. Unlike the [typeclass derives](./derive.md#types-a-derive-refuses),
these don't check for state they can't read: a `#private` field, a symbol key or an index signature is ignored.

---

## API Reference

### Service & Layer

| Export                    | Description                                                        |
| ------------------------- | ------------------------------------------------------------------ |
| `@service`                | Generate Context.Tag and accessors                                 |
| `layer<S, [R], E>(impl)`  | Create a layer for `S` that requires `R` and can fail with `E`     |
| `layerMake<R>(...layers)` | ZIO-style explicit wiring from listed layers                       |
| `resolveLayer<R>(opts?)`  | Implicit wiring from the layer consts in scope                     |
| `formatDebugTree()`       | Format resolved graph as a tree string (`/macros` only)            |
| `getProgramLayers()`      | A program's layer consts, from their declarations (`/macros` only) |

The last two are exported from `@typesugar/effect/macros`, not the package root.

### Zero-Cost Macros

| Macro                      | Description                                       |
| -------------------------- | ------------------------------------------------- |
| `@compiled`                | Transform `Effect.gen` to direct `flatMap` chains |
| `compileGen()`             | Expression-level generator compilation            |
| `specializeSchema()`       | Compile Schema to direct validation               |
| `specializeSchemaUnsafe()` | Compile Schema without error wrapping             |

### Diagnostics

| Code      | Category            | Severity | Description                          | Status  |
| --------- | ------------------- | -------- | ------------------------------------ | ------- |
| EFFECT001 | Service Resolution  | error    | No layer provides required service   | Emitted |
| EFFECT002 | Service Resolution  | error    | Layer provides wrong service type    | Planned |
| EFFECT003 | Service Resolution  | error    | Multiple layers provide same service | Emitted |
| EFFECT010 | Error Completeness  | warning  | Unhandled error types                | Planned |
| EFFECT011 | Error Completeness  | info     | Redundant error handler              | Planned |
| EFFECT020 | Layer Dependency    | error    | Circular layer dependency            | Emitted |
| EFFECT021 | Layer Dependency    | info     | Unused layer in composition          | Planned |
| EFFECT030 | Schema Drift        | error    | Schema/type drift detected           | Planned |
| EFFECT040 | Type Simplification | info     | Type could be simplified             | Planned |

### Derive Macros

| Export                  | Description               |
| ----------------------- | ------------------------- |
| `@derive(EffectSchema)` | Generate Schema.Struct    |
| `@derive(EffectEqual)`  | Generate an `Equivalence` |
| `@derive(EffectHash)`   | Generate a hash function  |

---

## How It Works

`@typesugar/effect` uses TypeScript's compiler API to:

1. **Analyze** Effect patterns at compile time
2. **Transform** abstractions into direct code
3. **Report** wiring errors (missing layers, cycles) at compile time
4. **Preserve** Effect's runtime semantics (fibers, interruption, scheduling)

The optimization removes **abstraction overhead** while keeping **runtime behavior** intact. Your code runs on Effect's full fiber runtime — just faster.

---

## Learn More

- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/effect)
- [API Reference](/reference/packages#effect)
