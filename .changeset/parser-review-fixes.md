---
"@typesugar/parser": patch
---

`sepBy` and `sepBy1` stop when the separator and the item both match nothing. They looped until memory ran out.

A parser from `buildParser` or the runtime `grammar` tag keeps working after input that overflows the stack. Each `parseAll` that threw a `RangeError` left the parser able to read less nesting than before.

The code from the `grammar` macro and `generateParserCode` no longer uses a `Map` declared or imported around it.
