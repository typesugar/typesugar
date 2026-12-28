---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

An instance comes before an entry also where the value is a constant whose entries can be read. For `const lib: Record<string, () => string> = { tag: () => "entry" }`, `lib.tag()` ran the entry's code, and with a parameter of the same type it ran the instance. Now both run the instance, and TS9054 says where that is a change. TS9054 no longer says so for an entry that 0.5 couldn't put in place of the call, such as one with a loop.
