---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A method call on what an extension call returned is rewritten in more cases. These were left as method calls, which failed at run time, and `check` said nothing about most of them:

- a chain of extensions declared in the same file: `[1, 2].addTo(1).addTo(2)`
- an extension called on a part of the result, or on what a method of its own returned: `users.sortBy(byAge).slice(1).chunk(2)`, `"a".toTeam().name.shout()`, `(await id.load()).name.shout()`
- a method of an `@opaque` type: `[1, 2].firstOption().map(f)`

Where typesugar can't tell the type of the value and an extension of that name is in scope, there is now a warning.
