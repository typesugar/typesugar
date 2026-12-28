# @typesugar/effect

> 📖 **Full documentation:** [Effect-TS Integration guide](https://typesugar.org/guides/effect). The microsite is the canonical reference; this README is a quickstart.

Zero-boilerplate services, automatic layer wiring, and compile-time optimization for Effect-TS.

## Installation

```bash
npm install @typesugar/effect effect
```

It needs Effect 3.11 or a later Effect 3. The instances for `DateTime` need Effect 3.6, and turning a number
into a `BigDecimal` needs 3.11. With an older Effect:

- npm stops the install with `ERESOLVE`. pnpm only warns about the peer dependency.
- Before 3.6, importing the package fails: `'effect' does not provide an export named 'DateTime'`.
- From 3.6 to 3.10, `BigDecimal.unsafeFromNumber is not a function` when a number is turned into a `BigDecimal`.

## Quick Start

```typescript
import { Effect } from "effect";
import { service, layer, layerMake } from "@typesugar/effect";

/** @service */
interface Database {
  query(sql: string): Effect.Effect<string>;
}

/** @service */
interface UserRepo {
  findById(id: string): Effect.Effect<string>;
}

const databaseLive = layer<Database>({
  query: (sql) => Effect.succeed("rows for " + sql),
});

const userRepoLive = layer<UserRepo, [Database]>(
  Effect.gen(function* () {
    const db = yield* DatabaseTag; // @service generates DatabaseTag
    return { findById: (id: string) => db.query("SELECT " + id) };
  })
);

// Wires userRepoLive's Database requirement to databaseLive
const appLayer = layerMake<UserRepo | Database>(userRepoLive, databaseLive);

const program = Effect.flatMap(UserRepoTag, (repo) => repo.findById("42"));
Effect.runSync(Effect.provide(program, appLayer)); // "rows for SELECT 42"
```

Check and build this with `--strict` (`typesugar check --strict`): `DatabaseTag` exists only once
`@service` has generated it, so plain `tsc` and the default check report it as missing.

`layer` takes the service as a type argument, so the compiler checks the implementation against it.
A layer's requirements come second and its errors third: `layer<UserRepo, [Database], DbError>(…)`.

`@service` generates a `Context.Tag` class (`DatabaseTag`) and a `Database` namespace of
accessors. `layer<…>(…)` makes a `Layer.succeed`, `Layer.effect` or `Layer.scoped`, and `layerMake`
composes the layers in dependency order (here
`userRepoLive.pipe(Layer.provideMerge(databaseLive))`). A missing layer is a compile error:
``[EFFECT001] No layer provides `Database` ``.

The package also has typeclass instances for Effect's data types: `+`, `<` and `===` on `BigDecimal`,
`Duration` and `DateTime` through [std's operators](https://typesugar.org/guides/effect#typeclass-instances),
and `seq:` over `Option`, `Either`, `Stream` and `STM`. With them, the functions of `@typesugar/collections` take a
`HashSet`, a `HashMap` and a `Chunk`: `union(a, b)`.

## Documentation

- [Effect-TS Integration guide](https://typesugar.org/guides/effect) — full reference
- [API Reference](https://typesugar.org/reference/packages#effect)
