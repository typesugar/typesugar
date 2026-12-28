---
"@typesugar/std": patch
"@typesugar/macros": patch
"@typesugar/core": patch
---

More of what do-notation left without a message:

- TS9235 (error) is for `seq:` too: a bind that can hold a value the `FlatMap` isn't for, such as one typed `Task<number> | Failed` with a `FlatMap<Task>`, when the instance's functions get the value (`style=static`). They crashed on that value, or went on with it. It is also reported where `par:` chains through such a `FlatMap`. This can stop a program that worked: if the functions handle the other type already, name the union (`type Loading = Task<number> | Failed`) and declare the instance for it, `@impl FlatMap<Loading>` in place of `@impl FlatMap<Task>`.
- TS9234 (warning) is also given for a `ParCombine` for a tag that is named through a namespace import (`ParCombine<Tags.ResultF>`), and for one of your own for `Array`, `Promise`, `Iterable` or `AsyncIterable` that has no `all=`: `par:` uses its own output for those types.
- TS9225 names the type as TypeScript shows it. It named only the first member of a union, the object that the bind calls a method of (`api` for `api.load()`), or `__object`. For a type without a name it says to give it one.
- A bind that is a union of a class of your own called `Promise` or `Array` is TS9225 when it has no instance. It got std's instance for the built-in type, and the program failed when it ran.

An `@impl` tag may name its type through a namespace, for every typeclass. An instance with `@impl Eq<Shapes.Point>` and no annotation is found for that type wherever one is looked for: by `summon`, `= implicit()`, a derived instance of a type with such a field, and an operator, so `===` on two `Shapes.Point`s now calls it where the file has imported the operators of `Eq`. It was passed over, mostly for a derived one. Do-notation compares such a type too:

- `FlatMap<Lib.Task>` is for that `Task`, and for no other type of the name. A tag that names no type still serves only the type that it is in the namespace of, as `Option.OptionTypeLambda` does `Option`.
- Every instance for the bind's own type counts alike, whatever its tag calls that type: `FlatMap<Lib.Task>`, `FlatMap<Task>`, or `FlatMap<T>` with an `import { Task as T }`. The nearest is used, and two as near are an error that says they are ambiguous. One that uses the type's own name was taken first, also from another file.
- A generic interface is a type of its own: with `@impl FlatMap<Task.Kind>` for an `interface Kind<A>`, a bind typed `Task` is now TS9225. Write `@impl FlatMap<Task>`.
