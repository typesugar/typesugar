---
"unplugin-typesugar": patch
---

With Vitest 5, tests no longer run on old expansions. Vitest keeps transformed files on disk and looks only at a file's own text, so after a field was added to a type in one file, a `derived<Eq<T>>()` in another still compared the old fields. A change of a `TYPESUGAR_*` variable had no effect either. The plugin now keeps the files it transforms out of that cache. The Vitest guide lists two setups that need `fsModuleCache: false`.
