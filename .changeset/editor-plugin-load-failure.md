---
"@typesugar/ts-plugin": patch
"@typesugar/transformer": patch
---

When the editor plugin that the VS Code extension bundles can't load, every file that imports typesugar now shows an error on that import, with the real reason. Before, the editor showed nothing, and the TypeScript server log named a missing file instead of the cause. Nothing is reported when the project's own copy of the plugin is working.

`typesugar doctor` now warns when `tsconfig.json` lists the editor plugin but an editor running the project's TypeScript can't find it: when it isn't installed, or when a pnpm workspace without hoisting has it only in a workspace package. It says which directory to install it in.
