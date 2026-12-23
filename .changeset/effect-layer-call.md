---
"@typesugar/effect": minor
---

`layer<UserRepo, [Database]>(impl)` makes the same layer as `@layer(UserRepo, { requires: [Database] })` on a `const`, in valid TypeScript. The compiler checks that the names exist, that `impl` has the service's members, and that no required service is left out. An implementation that can fail names its error third: `layer<UserRepo, [Database], DbError>(impl)`. A `Context.Tag` you wrote is `layer<typeof Clock>(…)`. `resolveLayer` and `layerMake` accept both spellings in one graph, and `@layer` still works.

**Breaking:** the tag class `@service` generates identifies as the interface, not as itself, so the type of an Effect that uses `UserRepo` changes from `Effect<A, E, UserRepoTag>` to `Effect<A, E, UserRepo>`. Replace the generated class with the interface where you wrote it as a requirement or as what a layer provides: `Layer.Layer<UserRepoTag>` becomes `Layer.Layer<UserRepo>`. Code that uses `UserRepoTag` as a value needs no change, and neither does what runs. A library that publishes declarations with generated tags has to be rebuilt, or its Effects still ask for the old class.

A layer whose implementation is a value from elsewhere (`@layer(Database) const live = plainObject;`) is now a `Layer.succeed`, and one that acquires a resource inside `Effect.gen` is a `Layer.scoped`. Both used to be a `Layer.effect` that failed when it ran.
