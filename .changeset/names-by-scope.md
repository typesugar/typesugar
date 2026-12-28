---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

Which extension a method call means, and which function is `implicit`, follows the scope and not the name:

- A file's own `@extension` function is called instead of a function of the same name in an object imported with `/** @extension */`. Before, `x.dbl()` could call the object's. typesugar warns that the import's tag has no effect.
- A `var` in a function's body no longer hides an extension from the default values of its parameters.
- A method call that leaves an `= implicit()` parameter without an instance is also reported where the project has `implicit` only from a package that exports it under another name.
