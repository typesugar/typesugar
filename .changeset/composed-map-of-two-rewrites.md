---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A file that uses a type parameter as `F<A>` and also has a macro gets a source map to the text you wrote. It led to the rewritten text, so errors from the bundler plugins' strict check were one line too low, and breakpoints with them. With a labeled block in an expression in the same file, the map was empty and every error was at the first character.
