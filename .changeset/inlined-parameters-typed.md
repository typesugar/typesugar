---
"@typesugar/transformer-core": patch
---

A function that an inlined call leaves behind, such as the one a curried method returns, keeps the parameter types it had
at the call. Without them, checking the expanded code reported TS7006, "Parameter implicitly has an 'any' type".
