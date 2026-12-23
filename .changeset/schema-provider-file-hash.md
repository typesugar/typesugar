---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.

In the editor, a script that a macro read now counts as changed when its unsaved text changes too, not only once it is saved. In webpack and Rspack, a file that a macro looked for and didn't find is watched as a missing dependency.
