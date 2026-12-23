---
"unplugin-typesugar": minor
---

**Breaking:** the bundler plugins transform more files and look for the tsconfig in a different place.

- **`.mts`, `.cts`, `.mjs` and `.cjs` files are transformed by default.** A macro in a `.mts` or `.cts` file stayed in the output with no message. As with `.js`, macros in `.mjs` and `.cjs` files need `allowJs` in the tsconfig. To keep the old default, pass `include: /\.[jt]sx?$/`.
- **The project root is esbuild's `absWorkingDir`, or webpack's or Rspack's `context`,** instead of the process's working directory. The tsconfig search starts there, and a relative `tsconfig` option and relative `include` and `exclude` globs resolve against it. If your tsconfig is somewhere else, pass its absolute path as `tsconfig`.
- **esbuild:** builds with different working directories can't share one plugin object. Call `typesugar()` once for each build.
- Relative globs also match when the project root is a symlink.
