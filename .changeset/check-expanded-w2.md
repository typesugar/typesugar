---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`--check=expanded` now checks `@opaque` and `@adt` types as declared (PEP-060 item 3 W2). Each erasure the expansion makes writes the boundary as a type assertion, `Some(x)` becoming `((x satisfies number | null) as unknown as Option<number>)`, so the expanded code type-checks against the types the source uses. TypeScript's emit drops the assertions, so the JavaScript runs the same; an argument that needs parentheses inside the assertion (`Some((x) => x)`, `Some(a ?? b)`, `Some(-1)`) keeps them in the output. The expanded text is now plain TypeScript with nothing served differently to the checker, so `build --emit-expanded` output checked by `tsc --noEmit` gives the same errors. The editor no longer shows false errors on `Some(...)` and `None` (seven on `docs/examples/fp/option-either.ts`), and a consumer's `m.value` on a library's `@opaque` type is erased to the value; it used to read `undefined` at run time.

**Breaking:** under `--check=expanded` (and `--strict`, `strictOutput`, the unplugin's `strict`), an implicit conversion between an `@opaque` type and its representation is an error: `const o: Option<number> = numberOrNull` and `const n: number = meters` report TS2322, and a representation passed where the type is expected reports TS2345. Today's default check still hides them. To migrate, convert explicitly: for fp's `Option`, `fromNullable(x)` (or `Some`/`None`) to make one and `toNullable(o)` (or `getOrElse`, `fold`) to read one; for your own type, its constructor, its identity accessor (`m.value`), or `x as unknown as Meters` where you mean to change the view. Inside the module that declares an `@opaque` type nothing is rewritten, so convert explicitly there too: `m.value` and method calls on the type itself are not erased in that file.

**Breaking:** `@typesugar/core` removes `opaqueTypesAsUnderlying`, `opaqueTypesAsUnderlyingServed` and `ServedText` (the runtime view the expanded check used to read `@opaque` types through). It adds `erasureTypesAt`, `declaredTypeNodeAt`, `assertErased`, `assertAs`, `erasedValueOf`, `skipErasureAssertions`, `isTypeNodeNameableAt` and `canonicalSymbol`; `@typesugar/macros` exports `collectInterfaceAccessors`.
