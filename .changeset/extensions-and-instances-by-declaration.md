---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/std": patch
"@typesugar/testing": patch
---

Extension methods, specialization instances and Result algebras are found by declaration, not by name (PEP-060 D2).

- `@extension` methods are import-scoped: a file gets one by importing the function (a renamed import renames the method: `import { clamp as clip }` → `(42).clip(0, 10)` is `clip(42, 0, 10)`), by importing an object with the `@extension` tag (PEP-064), or by declaring it itself with `@extension`. Same-file declarations are read from the declaration and checked by symbol identity at the call, and the receiver is matched by the first parameter's type, not by a type-name string. Nothing is registered process-wide, and compiled output no longer carries `__typesugar_registerExtension` calls. `registerExtensions()` / `registerExtension()` (deprecated) work only in the file that calls them, for a value declared there.
- Specialization instance methods are cached by the instance's declaration only.
- Result algebras and sources are registered under the declarations they target, so two with the same `name` no longer replace each other.
- A reference a macro emits at a call site means the declaration it was resolved to, even where a parameter or local of the same name shadows it there: an `= implicit()` fill-in, `summon<TC<T>>()`, and `extend(x).m()` (to a typeclass instance or an `@extension` function) use a protected alias in that case (an aliased import for an imported binding, a module-level `const __name_tsN__ = name;` after a same-file declaration). Before, the shadowing local was passed or called. New `MacroContext.referenceModuleBinding(name, at)` builds such references.
- `registerExtension()` / `registerExtensions()` are typesugar's macros only when the callee resolves to typesugar's export (renamed imports included). Another library's function of that name is called as written; before, it was erased and its import dropped.

**Breaking:** removes `standaloneExtensionRegistry`, `registerStandaloneExtensionEntry`, `findStandaloneExtension(s)`, `getStandaloneExtensionsForType`, `getAllStandaloneExtensions`, `withStandaloneExtensionFile`, `clearStandaloneExtensionsForFile`, `StandaloneExtensionEntry` (core and macros), `createRegistrationCall` and `isRegistryExtensionCalleeBound` (macros), and `getInstanceMethods`, `isRegisteredInstance`, `getRegisteredInstanceNames` and `getInstanceOrIntrinsicMethods` (macros). `registerInstanceMethodsFromAST(declaration, brand, methods)` now takes the declaration first and no name or program. An unmarked same-file function named after a method is no longer an extension. Re-registering a Result algebra now replaces only one with the same target declarations.
