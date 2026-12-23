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
