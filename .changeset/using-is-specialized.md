---
"@typesugar/macros": patch
---

A function or instance method that has a `using` is specialized like one with a `const`. It was left alone, with a TS9602 warning about a "mutable variable".
