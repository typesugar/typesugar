---
"@typesugar/type-system": patch
---

A `wrap`, `unwrap`, `newtypeCtor`, `packExists`, `useExists` or `unsafeRefine` call has the type of the call as you wrote it, in the type check of the expanded code and in the `.d.ts` files. Both read what the call compiles to:

- `export const id = wrap<UserId>(42)` was `export declare const id = 42;` in the `.d.ts`, and `newtypeCtor<UserId>()` was `(v: any) => any`, so a package's users could pass any number, or anything at all. Rebuild a package that exports such values.
- `wrap<UserId>(n)` in an `@impl` instance or in a `match` was "Type 'number' is not assignable to type 'UserId'" (TS2322), in `check` and `build`.
