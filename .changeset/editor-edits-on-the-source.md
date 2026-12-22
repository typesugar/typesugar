---
"@typesugar/transformer": patch
---

The editor plugin no longer damages a file that macros expand. Organize Imports, file renames, formatting, comment toggling, folding, the outline, call hierarchy, semantic colours and completions now use positions in your source; some of them used positions in the expanded code. In such a file, or one whose macros failed, Organize Imports sorts and combines imports but removes none, because a macro may need one that looks unused. Completing a macro you already import no longer imports it again. Renaming a name changes exactly its uses in your source, including those a macro replaced, such as the operands of `p + q`; it used to miss some, change unrelated words, or rename the symbol beside the cursor. Links in hovers, the related locations of an error and references across projects point at your source.

In every file, renaming an imported name no longer renames the original in other projects when your editor is set to add aliases, and "Move to file" and expandable hovers work. The plugin also works in projects under directories such as `packages/core`, which it used to skip.
