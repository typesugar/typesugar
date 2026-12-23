---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
---

A tagged-template macro can handle a member of its tag, such as `` name.member`...` `` or `` name["member"]`...` ``, by setting `memberTags: true`. It reads the member with the new `tagParts(node.tag)`.
