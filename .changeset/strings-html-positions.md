---
"@typesugar/strings": minor
---

**Breaking:** `html` refuses a value where escaping can't make it safe, or that has no text form. These are now compile errors:

- a value in a script, a style, a comment, an event handler, an unquoted attribute, a tag or attribute name, or an attribute `html` doesn't know to be plain text;
- a value whose type can be an array, an object, a function, `null`, `undefined` or a boolean.

A value that is a whole URL, or the start of one, is replaced by `about:invalid#blocked` unless its scheme is `http`, `https`, `mailto` or `tel`, or it has none.
