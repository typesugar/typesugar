---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
---

**A published function gets its instance.** A call of a package's `shown<A>(a: A, S: Show<A> = implicit())` left the instance out without a message, and the function threw when it ran: a `.d.ts` has no default values, so nothing said that the parameter is to be filled in. `typesugar build` and tsup with `withTypesugar({ dts: true })` now declare it as `/** @implicit */ S?: Show<A>`, and calls of such a function are filled in as those of your own are. If something else makes your declarations, write the tag before the parameter in the source. A package that was published without the tag has to be built again.

TS9013 also warns when `removeComments` drops these tags.

**`new` fills `= implicit()` in.** `new Walker(graph)` and `super(graph)` get the instance for a constructor's parameter, as calls do. They threw when they ran. Where no instance is found, that is TS9001.

An `undefined` that is passed for such a parameter of a published function is an error, as it is for one of your own.
