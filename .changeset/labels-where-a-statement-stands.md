---
"@typesugar/transformer-core": patch
"@typesugar/macros": patch
---

`match: switch` and comprehensions are expanded wherever a statement can stand: after `if (c)` or `else` and in a loop with no braces, in a
`case` clause, and under another label. There the label used to be left alone with no error, so `if (c) match: switch (x) { … }` ran as
an ordinary `switch` and took the wrong branch, or threw.

`if (c) seq: { … } yield: { … }` is now an error that asks for braces round both blocks, because the `if` ends before `yield:`.

`typesugar check` no longer reports "Function lacks ending return statement" (TS2366, TS7030) for a function whose end only an exhaustive
`match: switch` reaches: in both branches of an `if`, in a `default:`, under another label or in another `match: switch`.
In a `match: switch` inside another's case, it no longer reports the names that the outer case binds (TS2304) or the label itself ("Duplicate
label", TS1114).

It also reports errors that it used to hide. TS2366 is reported when no case may take the value: the `match: switch` has no `default:` and its value
is declared `any`, or is `unknown`, `object`, a type parameter or a branded string, whose cases typesugar can't check. And where macros are off
(`"use no typesugar"`), every error in a `match: switch` is reported, since it runs as written.

A `match: switch` with an `assert:` in it, or in a `@tailrec` function, no longer fails with "Cannot read properties of undefined".
