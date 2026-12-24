---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A file that uses a type parameter as `F<A>` gets a source map to the text you wrote. With a macro in the same file, the map led to the rewritten text, so errors from the bundler plugins' strict check and breakpoints were one line too low, and hover and go-to-definition in the editor didn't work. With a labeled block in an expression as well, the map was empty and every error was at the first character. The maps that `typesugar preprocess` writes now name their source file.
