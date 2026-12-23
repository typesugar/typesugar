---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": patch
---

A labeled block works inside an expression (PEP-066 Wave 2): as an argument, an array element, an operand, a property value, in parentheses, in a template or JSX expression, and after `await`: `render(page, let: { x << load(); } yield: { x })`. The order of evaluation is kept and nothing is left around the value in the output. A `return`, `break`, `continue` or `yield` that would leave such a block is TS9229.

For macro authors: `enclosingFunction(node)` in `@typesugar/core` finds the function a block is in as the user wrote it.
