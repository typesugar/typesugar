---
"@typesugar/core": patch
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

`/** @extension */` works on a `const` object. Every function in the object is an extension method in the file that declares it, as for a namespace:

```ts
/** @extension */
const NumberOps = { double: (n: number) => n * 2 };

(5).double(); // NumberOps.double(5)
```

A `let` object, a destructuring pattern, and a call that runs before the object is initialized are errors. Another file still needs the tag on its import.

`mayHaveLocalExtension` takes the type checker and the program as a third argument.
