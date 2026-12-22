---
"@typesugar/transformer": patch
---

The bundler plugins, the Node loader and the editor resolve modules as TypeScript does for your `moduleResolution`: `./x.mjs` finds `x.mts`, a package's `exports` conditions apply, a source file wins over output emitted next to it, and importing a stylesheet or an image no longer stops the build. Under `nodenext` they also accept `./user` for `./user.ts`, as bundlers do.
