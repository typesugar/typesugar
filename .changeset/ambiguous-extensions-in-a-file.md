---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

When two `@extension` declarations in one file both match a method call, the call is now an error that names them, as it already was for two imports. Until now the first in the file was used without a word:

```ts
/** @extension */
const Anything = { show: (x: unknown) => String(x) };
/** @extension */
const Dates = { show: (d: Date) => d.toISOString() };

new Date().show(); // error: Ambiguous extension method 'show' for type 'Date'
Dates.show(new Date()); // name the one you mean
```

A declaration matches when its first parameter takes the receiver and it takes that number of arguments; the types of the other arguments don't count. Declarations that take different types can still share a method name. The same goes for objects registered with `registerExtensions`, whatever type name they are registered under.

Two objects of one interface, class or factory type (`const Hex: Format`, `const Bin: Format`) were taken for one extension. They are now two, also when they are imported with `/** @extension */`: a call that both match is an error. One function under two names (`{ tag }`, `{ tag: First.tag }`, `{ ...First }`, `Object.freeze(First)`) is still one extension. What a call or a condition gives, such as `Object.assign({}, First)`, counts as an extension of its own, and so does a copy of a method that reads `this`.
