---
"@typesugar/contracts": patch
"@typesugar/core": patch
"@typesugar/transformer": patch
---

Fix output that stayed out of date after a change in another file (PEP-069).

- The bundler plugins, the editor and the disk cache expand a file again when one of its imports leads to another file: a new `x.ts` beside `x/index.ts`, another `paths` target, another copy of a package whose promises it used. The disk cache starts empty after the upgrade.
- All of them, and `typesugar watch`, expand a file again when a type it can reach changes: behind a re-export, in a global declaration or a module augmentation, in a workspace package, or in another version of an installed one. Until now a contract check that had been proven unnecessary could stay out.
- The disk cache also serves a file that is asked for before the files it imports.
- `typesugar watch` emits a file again when a `@refinement`, `@widens`, `@decidable`, `@frozen` or `@pure` tag it relied on changes, also in a file it imports indirectly.
- `typesugar watch` reports calls that a new or changed `requires:` in another file breaks.
- `typesugar watch` no longer emits every caller after an edit inside a function's body, only those that use a promise from that file.
- Declaration files of the project (`src/*.d.ts`) count as dependencies.
