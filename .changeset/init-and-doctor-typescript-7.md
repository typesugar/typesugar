---
"@typesugar/transformer": minor
---

`typesugar init` and `typesugar doctor` know projects on TypeScript 7.

- `init` no longer adds ts-patch, its `prepare` script and the tsconfig plugins there: ts-patch crashes on TypeScript 7, so every `npm install` failed. In a project without TypeScript it installs version 6, not the latest.
- `doctor` passes TypeScript 7 unless something in the project needs 6 (the editor plugin in `tsconfig.json`, ts-patch or ts-loader), and says which. It warns if this Node.js can't run your macro packages next to TypeScript 7.
- The `macro-plugin` template declares `typescript` as an optional peer dependency, `>=6.0.0`. With `<7.0.0`, npm refuses to install the package in a project on 7. Change yours the same way.
