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

An extension no longer replaces a method that the value has from what the call was given (the receiver, one of its elements or properties, or an argument): `orders[0].prop("price").clone()` calls the price's own `clone`. The call stays as written, with a warning. This includes a method that the result lacks: `form.omit(["keys"]).keys()`, where the field `keys` is a function, now warns and fails at run time.

New warnings, each only when an extension of that name is in scope:

- The type of the value can't be told, so the call stays as written: the parameter of a function that an extension call takes (`users.mapAll((u) => u.name.shout())`), a loop variable, a value that another file exports without a type annotation. There is no such warning for a name that a built-in type has a method of (`map`, `values`), as the value most likely has it itself.
- Two extensions have the name, and which one is meant depends on a part of the type that isn't known. typesugar calls the same one as before.

To settle any of these, annotate the value. The [extension guide](https://github.com/typesugar/typesugar/blob/main/docs/guides/extension-methods.md#chains-through-generic-extensions) lists what stays without a warning.
