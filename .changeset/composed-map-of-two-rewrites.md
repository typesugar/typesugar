---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A file that uses a type parameter as `F<A>` and also has a labeled block in an expression gets a source map again. It was empty, so the bundler plugins' strict check put every error of the file at its first character, and a debugger had nothing to map.
