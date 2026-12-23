---
"@typesugar/transformer": patch
---

The disk cache (`diskCache`, `typesugar build --cache`) isn't used across a change of `security.allowedMacroPackages`. After an approval was removed, a build with a warm cache still used what that package's macros had generated and didn't name the package.
