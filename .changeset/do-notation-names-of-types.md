---
"@typesugar/std": patch
"@typesugar/macros": patch
---

Do-notation compares the type of a bind with the built-in types by declaration, not by name. A class of your own, or of a library, that is called `Array`, `Promise`, `Iterable` or `AsyncIterable` no longer gets std's instance for the built-in one, also when it extends it:

- In `par:`, its own `.map` and `.ap` are called. The output was `Promise.all(…)`, or read the value as an iterable, also when the class had an instance.
- In `seq:`, it needs an instance, as every other class does: without one it is the error TS9225. It passed when the class happened to have the methods that std's instance calls, such as `then`.

A bind whose type is an alias:

- An alias of a union of promises, such as `type Loaded = Promise<number> | Promise<string>`, is served by std's instance for `Promise`, and an alias of an object type, such as `type Task<A> = { run(): A }`, by your instance for a tag `TaskF`. Both were errors.
- An instance for the alias itself comes before one that only covers it, also a nearer one, and however the bind is written. For `a << Task.load()`, which returns `type Loading = Task<number> | Task<string>`, that is your `FlatMap<Loading>`; it was `FlatMap<Task>`.
- `par:` over an alias with a static-style `FlatMap` of its own no longer combines through a `ParCombine` for the one class that all its members are. With your `FlatMap` for an alias of a union of Effects, it called `Effect.all`. It now chains through your instance, one bind after the other, unless there is a `ParCombine` for the alias or for a union that covers it.
