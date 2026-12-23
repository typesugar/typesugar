---
"@typesugar/contracts": patch
"@typesugar/lsp-common": patch
"@typesugar/macros": patch
---

A tagged template on a member of its tag (`` name.member`...` ``) counts as a use of the macro `name` in three more places: the editor's "Expand macro", inlining and specialization (a function that contains one is called, not copied), and the check that a call meets a `requires:` (what the template holds is left alone).
