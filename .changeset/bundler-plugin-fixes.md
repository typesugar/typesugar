---
"unplugin-typesugar": patch
---

Bundler plugin fixes:

- **esbuild and `tsup --watch`:** a rebuild expands macros again after an edit to a file that is bundled and that a macro reads types from. It kept the first build's expansion.
- **Vite:** `./user.ts?raw`, `?url` and `?worker` imports no longer replace the source of `user.ts` for other files' macros.
- **Rollup:** TypeScript files without a macro are compiled too, so the plugin works without another TypeScript plugin. Plugins listed after it still receive those files as TypeScript.
- **Config edits:** a change to the tsconfig, a config it extends or the typesugar config file takes effect on the next rebuild. A rebuild with a broken config fails, and the one after it is fixed works. With `diskCache` on, clear the cache after an edit to the typesugar config.
- **Errors:** esbuild gets each macro error with its position. webpack reports a macro error once, and its warnings name the line. Under Rollup, `strict` no longer adds type errors to a build that has already failed.
- **webpack's filesystem cache** is discarded when the plugin options change.
- **`withTypesugar`:** declarations leave out files that a `!` entry excludes, directories included, and use the plugin options' `tsconfig`. It takes an array of configs, and each config has its own declarations directory.
