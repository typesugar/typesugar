---
"@typesugar/transformer": patch
---

The editor plugin opens a project faster: it knows all of the project's files from the start, where it used to add them one at a time and check the types anew for each. Macros in the editor now also see a declaration that no file imports, such as a `declare const` in one of the project's `.d.ts` files.
