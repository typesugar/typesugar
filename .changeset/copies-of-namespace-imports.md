---
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A function of another file is no longer copied into this one when it is called through a namespace: `lib.shown(x, eqNumber)` with `import * as lib`, or `Inner.shown(x, eqNumber)` with an imported `export namespace Inner`. The copy's strings, numbers and regular expressions were cut out of the wrong file's text, so the JavaScript didn't parse, or had other values without a word. As for any imported function, the call now passes the instance, and TS9602 says so.
