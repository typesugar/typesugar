---
"@typesugar/effect": minor
---

`layer<UserRepo, [Database]>(impl)` makes the same layer as `@layer(UserRepo, { requires: [Database] })` on a `const`, in valid TypeScript. The compiler checks that the names exist, that `impl` has the service's members, and that no required service or error is left out. An implementation that can fail names its error third: `layer<UserRepo, [Database], DbError>(impl)`. A `Context.Tag` you wrote is `layer<typeof Clock>(…)`. `resolveLayer` and `layerMake` accept both spellings in one graph, and `@layer` still works; a part of its options that may name a service in a way it can't read, such as `Tags["Pool"]` or a spread, now gives a warning instead of being dropped silently. For an implementation that uses a tag `@service` generates, `typesugar check --strict` checks the lists.

`resolveLayer<R>()` and `layerMake<R>()` read more in `R`: `typeof Clock`, an alias of a union (`type App = UserRepo | HttpClient`), and the type a `Context.GenericTag` identifies as. A part of `R` that names no service is now an error; it used to be dropped.

**Breaking:**

- The tag class `@service` generates identifies as the interface, not as itself, so the type of an Effect that uses `UserRepo` changes from `Effect<A, E, UserRepoTag>` to `Effect<A, E, UserRepo>`. Replace the generated class with the interface where you wrote it as a requirement or as what a layer provides: `Layer.Layer<UserRepoTag>` becomes `Layer.Layer<UserRepo>`. Code that uses `UserRepoTag` as a value needs no change.
- A library has to be rebuilt if its published types mention a generated tag, its own or another library's. Its users then get the change too, so release it as breaking.
- In the expanded code an `@service` interface has an optional member, `[UserRepo.ServiceKey]`, that names the service. It keeps two services with the same members apart in types. Nothing sets it, and objects and mocks without it still fit. `UserRepo.ServiceKey` exists only as a type. Some type-level code on a service sees the member:
  - `keyof UserRepo` includes its key, which is a symbol. Where you need the names, as in `Record<keyof UserRepo, …>`, `Required<UserRepo>` or `K extends keyof UserRepo` used as a string, write `keyof UserRepo & string` (and `Required<Pick<UserRepo, keyof UserRepo & string>>`).
  - `interface Both extends Database, Logger {}` is an error. Write `type Both = Database & Logger`, or put `@service` on `Both`.
  - Spreading one service into an object for another (`const audited: Audited = { ...db, audit }`) is an error. Name the members (`query: db.query`), or spread `db as Pick<Database, keyof Database & string>`.
  - A service can't extend `Required<Database>`, or another type that makes optional members required. Extend `Required<Pick<Database, keyof Database & string>>`.
  - A service can't have a method named `ServiceKey`, or a `[key: symbol]` index signature.
- With `interface ReadOnly extends Database {}`, both services, TypeScript accepts a program that uses `ReadOnly` with only the layer of `Database` provided by hand (`Effect.provide(program, databaseLive)`). It fails when it runs. Wire such programs with `resolveLayer` or `layerMake`, which report the missing layer.
- A layer built from an Effect that needs a `Scope`, or whose requirements typesugar can't tell, such as one that uses a generated tag, is a `Layer.scoped`. A resource it acquires is released with the layer. It used to be a `Layer.effect`: that failed for want of a `Scope`, or, inside your own `Effect.scoped`, kept the resource open until that ended. If you relied on the second, provide the layer around all the code that uses the service.
- Layers for one generic service with other type arguments than the ones required, such as a `layer<Store<number>>(…)` for `Store<string>`, are an error.

A layer whose implementation is a value from elsewhere (`@layer(Database) const live = plainObject;`) is now a `Layer.succeed`. It used to be a `Layer.effect`, which failed when it ran.
