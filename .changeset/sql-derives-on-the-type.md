---
"@typesugar/sql": minor
---

**Breaking: `@derive(Read, Write, Codec)` writes `User.Read`, `User.Write` and `User.Codec`.** They were `ReadUser`, `WriteUser` and `CodecUser`, which `typesugar check` and the editor reported as unknown names.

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
