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

An extension no longer replaces a method that the value may have itself, because of what it was made from: `[new Money(5)].first()!.clone()` calls Money's `clone`. The call stays as written, with a warning.

New warnings, each only when an extension of that name is in scope:

- The type of the value can't be told, so the call stays as written: the parameter of a function that an extension call takes (`users.mapAll((u) => u.name.shout())`), a destructured or loop variable, a value that another file exports without a type annotation. A class field that is only set in the constructor and what a generator yields are left without a warning.
- Two extensions have the name, and which one is meant depends on a part of the type that isn't known. typesugar calls the same one as before.

Annotate the value, or call the extension as a function.
