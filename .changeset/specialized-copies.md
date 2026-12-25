---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A specialized copy of a function (a call that passes a known instance) is now right in cases where it wasn't:

- A function that is declared with `let`, or assigned to later, isn't copied. The copy ran the old function.
- A copy goes to the top of the module, as a function declaration, and calls with the same instances and types share it. For a call inside a function it was created on every run.
- The types of the call replace the function's type parameters in its body too, so `typesugar check --check=expanded` no longer reports "Cannot find name 'A'". A function that uses a type, a variable or a helper that can't be reached from the top of the module isn't copied, and neither is one with overloads, or one that tests the type of a value (`typeof x === "string"`).
- A method that has a helper with the name of a parameter of the function no longer calls that parameter.
- `equals: () => true` is inlined as `true`.

A package's instance is now always passed, also when the package ships its `.ts` source: its code stays in the package, so a new version or a patch takes effect. Before, that depended on whether TypeScript found a `.ts` or a `.d.ts` file. A method called on such an instance stays a call. For a hot path, declare the instance in your own source.

`createHoistedSpecialization` returns a function declaration, and takes an arrow function.
