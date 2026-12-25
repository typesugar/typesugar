---
"@typesugar/core": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/testing": minor
"@typesugar/playground": minor
"unplugin-typesugar": minor
---

A call that isn't specialized (TS9602) is information now, not a warning. The code is right and there is usually nothing to change, so `build`, `check`, `run`, `watch`, the bundler plugins, `node --import typesugar/register` and `tsc` with ts-patch don't report it. `typesugar expand` prints it, and the editor shows it as a hint at the call. If `tsc` with ts-patch failed only because of TS9602, it passes now.

- It isn't reported for a parameter that takes no instance, such as in `console.log(ordNumber)` or `Object.hasOwn(fields, key)`.
- `// @no-specialize-warn` is removed. There is no warning to turn off, and one left in your code does nothing. `// @no-specialize` works as before.
- The rule is for every diagnostic of severity `info`, a macro's own too: `expand` and the editor show it, and a build doesn't. It was reported as a warning.
- For code that uses the API: `severity` of a `TransformDiagnostic` can be `"info"`, `onDiagnostic` isn't called for information, and `createMacroTestContext`'s `warnings` don't include it.
