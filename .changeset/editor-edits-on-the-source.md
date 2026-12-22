---
"@typesugar/transformer": patch
---

The editor plugin no longer damages a file that macros expand. Organize Imports, file renames, formatting, comment toggling, folding, the outline, call hierarchy, semantic colours and completions now use positions in your source; some of them used positions in the expanded code. In such a file, Organize Imports sorts and combines imports but removes none, because a macro may need one that looks unused. The plugin also works in projects under directories such as `packages/core`, which it used to skip.
