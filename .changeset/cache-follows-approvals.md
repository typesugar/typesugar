---
"@typesugar/transformer": patch
---

The disk cache (the `diskCache` option of the bundler plugins, `typesugar run --cache`) isn't used across a change of `security.allowedMacroPackages`. After an approval was removed, a build with a warm cache still used what that package's macros had generated and didn't name the package. After one was added, the build still reported the package.

An error that stops the expansion of every file, such as an import of a package that isn't approved, no longer stays on the other files after the import is removed: in the disk cache, in the editor, or in a Vite dev server. The search for unapproved packages now runs once for a program instead of once for each file, so the error shows sooner on the other files of a large project.
