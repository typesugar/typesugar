---
"@typesugar/transformer": minor
---

`typesugar init` and `typesugar doctor` know projects on TypeScript 7.

- `init` no longer adds ts-patch, its `prepare` script and the tsconfig plugins to a project on another TypeScript than 6. ts-patch crashes on 7, so every `npm install` failed there. If an earlier `init` added the script to a project that is now on 7, run `init` again: it takes ts-patch out of it.
- `init` goes by the version that its installs bring, whatever the range says (`latest`, `catalog:`, `>=5 <8`). A TypeScript that only another package brought in doesn't count as the project's: `init` then installs version 6.
- `doctor` passes TypeScript 7 unless something in the project needs 6 (the editor plugin in `tsconfig.json`, ts-patch or ts-loader), and says which. It fails if a script runs ts-patch on 7, also one in the root of the workspace. It warns if this Node.js can't run your macro packages next to TypeScript 7.
- The `macro-plugin` template declares `typescript` as an optional peer dependency, `"*"`. With `<7.0.0`, npm refuses to install the package in a project on 7. Change yours the same way.
