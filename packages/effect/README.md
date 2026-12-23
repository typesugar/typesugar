# @typesugar/effect

> 📖 **Full documentation:** [Effect-TS Integration guide](https://typesugar.org/guides/effect). The microsite is the canonical reference; this README is a quickstart.

Zero-boilerplate services, automatic layer wiring, and compile-time optimization for Effect-TS.

## Installation

```bash
npm install @typesugar/effect effect
```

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

@layer(Database)
const databaseLive = {
  query: (sql: string) => Effect.succeed("rows for " + sql),
};

@layer(UserRepo, { requires: [Database] })
const userRepoLive = Effect.gen(function* () {
  const db = yield* DatabaseTag; // @service generates DatabaseTag
  return { findById: (id: string) => db.query("SELECT " + id) };
});

// Wires userRepoLive's Database requirement to databaseLive
const appLayer = layerMake<UserRepo | Database>(userRepoLive, databaseLive);

const program = Effect.flatMap(UserRepoTag, (repo) => repo.findById("42"));
Effect.runSync(Effect.provide(program, appLayer)); // "rows for SELECT 42"
```

`layer` also takes the service as a type argument, which is valid TypeScript, so the compiler checks
the implementation against the service. This is the same layer as above:

```typescript
const databaseLive = layer<Database>({
  query: (sql) => Effect.succeed("rows for " + sql),
});
```

A layer's requirements come second and its errors third: `layer<UserRepo, [Database], DbError>(…)`.

`@service` generates a `Context.Tag` class (`DatabaseTag`) and a `Database` namespace of
accessors. `@layer` and `layer<…>(…)` make a `Layer.succeed`, `Layer.effect` or `Layer.scoped`, and `layerMake`
composes the layers in dependency order (here
`userRepoLive.pipe(Layer.provideMerge(databaseLive))`). A missing layer is a compile error:
``[EFFECT001] No layer provides `Database` ``.

## Documentation

- [Effect-TS Integration guide](https://typesugar.org/guides/effect) — full reference
- [API Reference](https://typesugar.org/reference/packages#effect)
