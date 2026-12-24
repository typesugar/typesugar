---
"@typesugar/codec": patch
"@typesugar/effect": patch
"@typesugar/macros": patch
---

A name that the same file exports is now found where a macro looks a name up:

- `/** @impl Eq<Pt> */` on `derived<Eq<Pt>>()` no longer reports that the tag doesn't match when the
  file exports `Pt`. The same goes for an exported alias of it and for a type in an exported namespace.
- An `@impl Eq<Pt>` instance in an exported namespace, beside its `Pt`, is now used. Until now `summon<Eq<geo.Pt>>()`
  derived another one, and `===` on two of them stayed as it was. Code that relied on that changes, and a second
  instance for the type is now an "Ambiguous" error.
- `@layer(Out, { requires: [Clock] })` finds the layer of an exported `Clock` whose tag is a `GenericTag<Clock>`.
- An inherited field's `@defaultValue(NONE)` with `export const NONE` in the same file is no longer
  refused with "can't be copied here".
