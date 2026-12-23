---
"@typesugar/transformer": patch
---

The disk cache (the `diskCache` option of the bundler plugins, `typesugar run --cache`) isn't used across a change of `security.allowedMacroPackages`. After an approval was removed, a build with a warm cache still used what that package's macros had generated and didn't name the package.
