---
"@typesugar/transformer": patch
---

The bundler plugins, the Node loader and the editor resolve modules as TypeScript does for your `moduleResolution`: `./x.mjs` finds `x.mts`, a package's `exports` conditions apply, a source file wins over output emitted next to it, and importing a stylesheet or an image no longer stops the build. An import that only a bundler resolves, such as `./user` for `./user.ts` under `nodenext`, is found too. With `strict: true`, an import that ends in `.ts` is now an error (TS5097), as with `tsc`: set `allowImportingTsExtensions` in your tsconfig, or write `.js`.
