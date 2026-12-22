---
"@typesugar/transformer": patch
---

`typesugar doctor` finds packages that a workspace installs or declares at its root, no longer asks for the tsconfig transform plugin in a project that expands macros with a bundler plugin, and no longer warns that typesugar's packages have different versions, which they always do.
