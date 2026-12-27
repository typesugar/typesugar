---
"@typesugar/transformer": patch
---

The editor plugin opens a project faster: it knows all of the project's files from the start, where it used to add them one at a time and check the types anew for each. An edit of a file that many others import is also cheaper there: the types are checked anew once, not once for each of those files. So is an install: the types are checked anew once after it, and some changes of packages that were missed before are now seen.

Macros in the editor now also see a declaration that no file imports, such as a `declare const` in one of the project's `.d.ts` files. It counts as soon as it is typed, also in a file that was empty or a module before.
