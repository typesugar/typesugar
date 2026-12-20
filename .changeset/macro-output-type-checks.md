---
"@typesugar/fusion": patch
"@typesugar/std": patch
---

Macro output type-checks where the source does, and keeps the source's errors (PEP-060 item 3). A compiled `pipe`
(`defineLazyPipe`) declares each callback with the type its step gives it, calls steps run whole data-first, and emits
labels only where they are used; it leaves a call as written when a step can't type a callback, a step has type
arguments, or a callback's type names a type declared inside another callback. `fused()` types a `reduce` accumulator,
passes a callback only the arguments it declares, and calls a callback that declares `this` without one. A
`match: switch` whose cases cover the type writes its last case as `default:` when TypeScript can narrow it, so a
function that returns from every case no longer reports TS2366.
