---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/typeclass": minor
"typesugar": minor
---

**A published function gets its instance.** A call of a package's `shown<A>(a: A, S: Show<A> = implicit())` left the instance out without a message, and the function threw when it ran: a `.d.ts` has no default values, so nothing said that the parameter is to be filled in. `typesugar build` and tsup with `withTypesugar({ dts: true })` now declare it as `S?: Implicit<Show<A>>`, and calls of such a function are filled in as those of your own are. A package that was published before has to be built again.

**`Implicit<T>`, exported next to `implicit`,** is the type of such a parameter where it can't have a default: `type Print = <A>(value: A, S?: Implicit<Show<A>>) => void`, an interface or an overload. If something other than typesugar makes your declarations, write it in the source: `S: Implicit<Show<A>> = implicit()`.

**`new` fills `= implicit()` in.** `new Walker(graph)` and `super(graph)` get the instance for a constructor's parameter, as calls do. They threw when they ran. Where no instance is found, that is TS9001, and where only a constructor's implementation has the parameter, not the overload that is called, that is an error too.

An `undefined` that is passed for such a parameter of a published function is an error, as it is for one of your own.
