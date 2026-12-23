---
"@typesugar/transformer": patch
---

In a project that installs only `typesugar`, with a package manager that hides its dependencies (pnpm without hoisting, Yarn Plug'n'Play), typesugar now finds the macros of `@typesugar/std`. A file that uses `let:` without its import gets the warning that names the import again, and `typesugar doctor` checks the registered macros instead of skipping that check.
