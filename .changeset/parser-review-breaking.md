---
"@typesugar/parser": minor
---

**Breaking:** `` grammar`...` `` reads escapes as they are written, so `'\''`, `"\""` and `"\\"` now work in a template. A backslash that was doubled to get past JavaScript must be written once: `"\\n"` now means a backslash and an `n`. An escape outside a string literal, such as a line continuation, is an error, and so is `\{`: write `\${` for `${`.

**Breaking:** `..` is always a range and needs a string literal on each side. Spaces around it are allowed: `'0' .. '9'` used to match `0`, any two characters and `9`. Two wildcards must be written `. .`. An end that isn't one character, such as `'a'..'zz'` or an emoji, and reversed ends are grammar errors.

**Breaking:** `e+` accepts an empty match, as `e e*` does. `("a"?)+ "b"` now matches `b`.

**Breaking:** defining a rule twice is a grammar error. The last definition used to win.

**Breaking:** `quotedString()` decodes `\uXXXX`, `\b` and `\f`, and fails on an escape JSON doesn't have. It used to keep the character after the backslash.

**Breaking:** `buildParser` returns `Grammar<unknown>` unless you give it a type. It was `Grammar<string>`, but most grammars return arrays.

Grammar errors name the fault and its position, such as an unclosed group or an unknown escape. A rule's expression may start on the line after `=`.
