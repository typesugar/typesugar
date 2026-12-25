---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A method call on what an extension call returned is rewritten in more cases. These were left as method calls, which failed at run time, and `check` said nothing about most of them:

- a chain of extensions declared in the same file: `[1, 2].addTo(1).addTo(2)`
- an extension called on a part of the result, or on what a method of its own returned: `users.sortBy(byAge).slice(1).chunk(2)`, `"a".toTeam().name.shout()`, `(await id.load()).name.shout()`
- a method of an `@opaque` type: `[1, 2].firstOption().map(f)`

Where the value may have a method of the extension's name itself, the call stays as written, with a warning where typesugar can't tell: `moneys.take(2).first()!.clone()` calls the money's own `clone`. After a `!`, a property, an element or an `await`, it can tell only if the result is declared in a plain form (a type without type parameters, `T`, `T | undefined`, `T[]`, `{ v: T }`), so `users.first()!.pick(["id"])` with remeda warns: write `(users.first() as User).pick(["id"])`. This now includes a result that is declared as a type parameter: `items.firstOf().label()` called the extension `label` before, and now calls the item's own, or fails at run time if the item has none. A call on an object with a field of the method's name whose type can't be told (`Record<"clone", T[K]>`) also stays as written, if the field may be a function.

Three cases call the extension without a warning where they called the value's own method before. A part of a result goes by its declared type: when `"a".toTeam().owner` is declared as `{ id: number }`, `"a".toTeam().owner.label()` now calls the extension `label` for that type, though the owner may have a `label` of its own. So does a value of the type parameter of a generic function or class around the call. And in `texts.mapAll((x) => parse(x))[0]!.label()`, where `x` has no type and `parse` has overloads, the first overload counts.

New warnings, each only when an extension of that name is in scope:

- The type of the value can't be told, so the call stays as written: the parameter of a function that an extension call takes (`users.mapAll((u) => u.name.shout())`), a loop variable, a value that another file exports without a type annotation. There is no such warning for a name that a built-in type has a method of (`map`, `values`), as the value most likely has it itself.
- Two extensions have the name, and which one is meant depends on a part of the type that isn't known. typesugar calls the same one as before.

To settle any of these, annotate the value. The [extension guide](https://github.com/typesugar/typesugar/blob/main/docs/guides/extension-methods.md#chains-through-generic-extensions) lists what stays without a warning.
