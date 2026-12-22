---
"@typesugar/transformer-core": patch
---

An instance whose method calls itself (`Show` for a linked list, `Eq` for a tree), directly, through other instances or by passing itself to one, no longer fails the file with `Maximum call stack size exceeded`. Such a method is inlined where your code calls it, and the calls left inside it stay calls. Instance calls nested more than ten deep also stay calls.
