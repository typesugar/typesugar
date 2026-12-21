---
"typesugar": minor
"@typesugar/core": minor
"@typesugar/std": patch
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"unplugin-typesugar": minor
---

`import "typesugar/required";` makes a file fail to build or run if the transformer didn't process it. The transformer removes the import; the module has types and no JavaScript, so a bundler or Node that meets it can't resolve it and names the file. `@typesugar/core/required` is the same guard for a project without the umbrella package.

The builds, the bundler plugins, the Node loader and the editor warn (TS9705) about a file that uses typesugar, has no guard, and loads no other guarded source file of the project. Set `requiredGuard: "off"` in `typesugar.config.ts` to turn the warning off. `typesugar init` and the project templates write the guard.
