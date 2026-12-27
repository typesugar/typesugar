---
"@typesugar/validate": minor
---

`validate<T>()` is also a [Standard Schema](https://standardschema.dev), as Zod, Valibot and ArkType schemas are. So routers and form libraries that accept one of those accept `validate<User>()`: Hono's `sValidator`, TanStack Form and others.

**The `path` of a `ValidationError` is an array of keys.** It was a string:

| Before                                  | After                                      |
| --------------------------------------- | ------------------------------------------ |
| `{ path: "$.tags[1].n", message: "…" }` | `{ path: ["tags", 1, "n"], message: "…" }` |
| `{ path: "$", message: "…" }`           | `{ path: [], message: "…" }`               |

Where your code prints a path, write `formatPath(error.path)`. TypeScript reports a path used as a string, except in a template string: `` `${error.path}` `` compiles and gives `tags,1,n`, so search for those. The message of a `ValidationFailedError` still has the paths as text; a key of a record is now written `$.notes.door` instead of `$.notes["door"]`.

**`validate<T>()` needs `@typesugar/validate` when it runs**, as `assert<T>()` does: its output imports `asStandard`, which makes the function a Standard Schema. If the package is in your `devDependencies`, move it to `dependencies`. `is<T>()` and `validate<T>(value)` still import nothing.

New exports: `formatPath`, `asStandard` and the type `StandardValidator`.
