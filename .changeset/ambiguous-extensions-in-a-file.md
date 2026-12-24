---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

When two `@extension` declarations in one file both fit a method call, the call is now an error that names them, as it already was for two imports. Until now the first in the file was used without a word:

```ts
/** @extension */
const Anything = { show: (x: unknown) => String(x) };
/** @extension */
const Dates = { show: (d: Date) => d.toISOString() };

new Date().show(); // error: Ambiguous extension method 'show' for type 'Date'
Dates.show(new Date()); // name the one you mean
```

Declarations that take different types can still share a method name.
