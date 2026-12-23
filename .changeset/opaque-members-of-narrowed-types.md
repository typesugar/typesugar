---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
---

Methods of an `@opaque` type are rewritten on a narrowed or branded value. `if (isSome(o)) o.map(f)` compiled to a call of a method that doesn't exist at run time, because `isSome` narrows `o` to `Option<A> & { __some: true }`. `Option<A> & Brand`, `T extends Option<A>` and the result of a fluent `match(…)` had the same fault. So did an accessor (`b.value`) on an intersection. A method of a union is rewritten when one call of the companion function takes every member.

Still left as written, and reported as TS9228 by `typesugar check --check=expanded`: a member that another part of the type declares too, a union with a type that isn't `@opaque`, a method of a union such as `Option<number> | Option<string>` whose companion is generic (write `(o as Option<number | string>).toArray()`), a method call after a `?.` on one of these types, and any of these inside a `let:` or `match` that binds a name another variable in scope has (rename one).

If a value leaves such a `match` and its member is read afterwards (`const z = match(m).case({ k: "l", p }).then(p)…; z.value`, where another `p` in scope is `@opaque`), it is now rewritten by the other variable's type. The expanded check reports that, unless the member is a method whose companion function also accepts the value it gets. Rename one of the two here as well.

Three uses that compiled to wrong or invalid JavaScript are reported as TS9228 too: `b.value` where `let:` or `match` binds a `b` that isn't `@opaque` and another `b` in scope is, a member of `super`, and a method whose companion function is exported under a name that no import can bind (a reserved word, `await`, `eval`).
