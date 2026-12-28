---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/math": patch
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"unplugin-typesugar": minor
"typesugar": minor
---

**A derive uses the instance in scope for a field that is a primitive, a literal, an enum, a brand, an array or a tuple.** With an `/** @impl */` `Eq<string>` that ignores case, `@derive(Eq)` on `{ name: string }` ignores case too, and so do the elements of a `string[]`. It used to write `a.name === b.name`, whatever was in scope. This goes for every typeclass:

- **With a `Json<string>` of your own, a derived `Json` writes other JSON than before.** What an earlier version stored may not be read back.
- The warning TS9054 names each type whose code changes. It goes in a later release, so don't skip this one when you upgrade.
- An instance without a tag isn't used for these fields. Without a tagged one, the code is as before.
- TS9053 warns when the instance came with an import made for something else. `typesugar fix` imports it by name.
- TS9052 is the error for two instances that fit equally well. A derive used to say that there was none.
- TS9109 warns when a type derives std's `Eq` and `Hash`, under whatever name the file imports them, and only its `Eq` uses an instance of yours.
- **An instance has to stand above the first use that runs while the file loads.** With `caseless` below the type, `User.Eq` used at the top level throws "Cannot access 'caseless' before initialization", where it compared in place before. The help of TS9054 says so when the instance stands below the type.
- `Ord`, `Hash` and `Show` now derive for a literal, a brand and an enum, and for a tuple with an instance of yours. `Ord` and `Show` also derive for arrays that they refused: `readonly string[]`, `(string | null)[]` and arrays of enums.

These are refused, because the instance was wrong:

- `@derive` on a type with a built-in underneath, such as `interface Tags extends Set<string>` (TS9106). `Eq` compared the sizes, and `Clone` gave `{}`. Make the set a field.
- `@derive(Clone)`, `Debug` and `Json` on a generic type (TS9106), as `Eq` mostly was. Declare an instance for one use of it: `derived<Clone<Box<number>>>()`.
- An `@impl` tag that names another type or typeclass than the constant has (TS9012). It may name a typeclass that the constant's own extends, such as `Eq<Money>` above an `Ord<Money>`.

These worked, and are refused too. The message of each has the way out:

- A union such as `Sku | Id` or `Sku | "none"`, with an instance of yours for only one part (TS9106): nothing tells the parts apart when the code runs. Declare an instance for the whole union.
- A derived `Json` for a `string | number` field, with a `Json<string>` of yours in scope (TS9106). Declare a `Json<string | number>`.
- A function that `Clone` has no instance for, wherever the derive meets it: in `derived<Clone<T>>()` (TS9107), in `summon<Clone<T>>()` (TS9001) and in a member of a union with `@derive(Clone)` (TS9106). The copy shared the function with the original, without a message. Only `@derive` on an interface or a class refused it. To share it, say so: `/** @impl */ const cloneRun: Clone<() => void> = { clone: (f) => f };`.
- `/** @impl Money */` above a constant of type `Eq<Money>`, and a note of one word, such as `/** @impl caseless */` (TS9012). Write `/** @impl */`.
- `/** @impl Eq<Money> */` above a constant whose type is only assignable, such as `Eq<Readonly<Money>>` or `Eq<{ cents: number }>` (TS9012). Correct the annotation.

Also fixed:

- A field whose instance has a name that the derived code uses itself, such as `const a`, is TS9106. The code called the wrong `a` and threw.
- A derived `Eq` compares the holes of an array: `[, 1]` and `[0, 1]` were equal.
- A derive or an `@impl` on a type in a function writes no `namespace` there, which `check --strict` refused.
- `derived<…>()` writes an `/** @impl */` tag in the output and the `.d.ts`.
- TS9013 warns when a build's `removeComments` drops the tags from its `.d.ts` files. Projects that install the package need them.
