---
"@typesugar/transformer-core": patch
---

Method syntax for a derived instance (`p.equals(q)`) now names the companion by where its type is declared. Calls on a type in a namespace, a default export, or a type its module exports under another name used to be rewritten to a reference that didn't exist; they now run. A type its namespace or module doesn't export is reported as an error that says so.

`super.equals(other)` passes `this` as the receiver instead of emitting `super` as an argument, a class held in a variable (`const U = User; U.equals(a, b)`) works like the class itself, and a class of yours called `Generator` or `Iterator` is no longer mistaken for the built-in one.

A value read by a method on the class itself (`const p = User.fromJson(json)`, or `User.fromJson(json).debug()`) now has the instance's type: `p.debug()` used to be resolved for `typeof User`, and printed the wrong thing.
