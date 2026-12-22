---
"unplugin-typesugar": minor
---

**Breaking:** the bundler plugins transform more files and look for the tsconfig in a different place.

- **`.mts`, `.cts`, `.mjs` and `.cjs` files are transformed by default.** A macro in one stayed in the output with no message. To keep the old default, pass `include: /\.[jt]sx?$/`.
- **The tsconfig search and relative `include` and `exclude` globs start at esbuild's `absWorkingDir` or webpack's `context`**, where one is set, instead of the process's working directory. If your tsconfig is somewhere else, pass `tsconfig`.
