---
"@typesugar/transformer-core": patch
---

An instance whose method calls itself (`Show` for a linked list, `Eq` for a tree) no longer fails the file with `Maximum call stack size exceeded`. The method is inlined once at each call, and the self-call inside it stays a call.
