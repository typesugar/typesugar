---
"@typesugar/codec": patch
"@typesugar/macros": patch
---

A name that the same file exports is now found where a macro looks a name up:

- `/** @impl Eq<Pt> */` on `derived<Eq<Pt>>()` no longer reports that the tag doesn't match when the
  file exports `Pt`. The same goes for an exported alias of it and for a type in an exported namespace.
- An inherited field's `@defaultValue(NONE)` with `export const NONE` in the same file is no longer
  refused with "can't be copied here". Neither is `@defaultValue({ NONE })` with an imported `NONE`.
