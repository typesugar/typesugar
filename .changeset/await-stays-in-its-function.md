---
"@typesugar/macros": patch
---

An argument with `await` or `yield` no longer produces code that doesn't parse. With `get: (a) => { const x = a; return x; }`, `inst.get(await id())` became `(() => { const x = (await id()); return x; })()`, where `await` is in a function that isn't `async`. The argument now stays outside that function: `((a) => { const x = a; return x; })(await id())`. The same goes for an operator on a type with an instance, such as `(await a) + (await b)`.

A method that gives a parameter type arguments (`const g = f<number>`) no longer keeps the parameter's name in the inlined code, where it isn't declared.
