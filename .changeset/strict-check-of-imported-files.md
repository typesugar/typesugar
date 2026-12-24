---
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

The bundler plugins' `strict` check now covers the files of your project that only an import reaches. When `tsconfig.json` listed the entry alone, `strict: true` checked the imported files without expanding their macros, so correct code failed the build, and `strict: "incremental"` didn't report their errors at all. An error that `strict: "incremental"` missed this way can now fail your build.

`strict: "incremental"` also sees an edit to an imported `.d.ts` or JSON file, and a file that is deleted or created. Until now, creating a file after importing it left a false "Cannot find module" error. When the import goes through `paths`, a rebuild in watch mode or from the disk cache now sees such a file too, also without `strict`.
