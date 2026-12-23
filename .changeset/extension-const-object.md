---
"@typesugar/core": patch
"@typesugar/eslint-plugin": patch
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

`/** @extension */` works on a `const` object. Every function in the object is an extension method in the file that declares it, as for a namespace:

```ts
/** @extension */
const NumberOps = { double: (n: number) => n * 2 };

(5).double(); // NumberOps.double(5)
```

A `let` object, a destructuring pattern, and a call at the top level above the object are errors. Another file still needs the tag on its import.

`typesugar check`, the editor and the ESLint plugin no longer report a file's own `@extension` function, object or namespace as unused when an extension call uses it. A function's own properties are never extension methods.

`mayHaveLocalExtension` takes the type checker and the program as a third argument.
