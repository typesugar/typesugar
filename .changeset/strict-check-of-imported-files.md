---
"@typesugar/transformer": patch
---

The bundler plugins' `strict` check now covers the files of your project that only an import reaches, as `typesugar check --strict` does. When `tsconfig.json` listed the entry alone, `strict: true` checked the imported files without expanding their macros, so correct code failed the build, and `strict: "incremental"` didn't report their errors at all. An error that `strict: "incremental"` missed this way can now fail your build.
