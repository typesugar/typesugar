---
"@typesugar/transformer-core": patch
---

The editor's fix for a retired label (`all:` is now `par:`) is no longer offered where it would import a name that isn't there: in a file that imports `all` from a project file that passes on only `all`.
